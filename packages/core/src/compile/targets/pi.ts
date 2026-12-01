/**
 * Pi (exec mode, docs/research/harness-targets.md §2): `.pi/prompts/<cmd>.md` (the `/cmd`
 * entry), the launcher (`pi -a -p`, the role appended to the system prompt, a session per step
 * that `--answer` resumes, the tool map), and `.pi/extensions/flowbench-guard.ts`, which blocks
 * the deny rules, asks for the ask rules (blocks them when nobody can be asked) and runs the
 * agents' PreToolUse/PostToolUse hooks. Roles, skills and AGENTS.md are the shared exec layer.
 */
import type { AgentDef, FileEntry } from '@flowbench/schema';
import { LineWriter } from '../../text/index.js';
import { entryOf } from '../files.js';
import type { Perms } from '../perms.js';
import { O, type Model } from '../model.js';
import { scriptFile } from '../paths.js';
import { endDot, oneLine } from '../../text/prose.js';
import { commandOf, rootTriggers, triggerWf } from '../entry.js';
import { PI_BUILTIN_COMMANDS, PI_HOOK_EVENTS, PI_TOOLS } from './caps.js';
import { bashPrefix, emitLauncher, rowsOf } from './exec.js';
import type { TargetAdapter } from './types.js';

/** `--tools` for an agent: its tools mapped (bash always: it runs fb.sh), read-only ones
 *  without edit and write; empty = Pi's default set. */
export function piTools(a: AgentDef): string {
  const ro = a.workspace === 'readonly';
  if (!a.tools) return ro ? 'read,bash,grep,find,ls' : '';
  const out: string[] = [];
  for (const t of [...a.tools, 'Bash']) {
    const p = PI_TOOLS[t];
    if (p && !out.includes(p) && !(ro && (p === 'edit' || p === 'write'))) out.push(p);
  }
  return out.join(',');
}

const RUN = [
  'native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf \'%s\\n\' "$1"; fi; }',
  '# one session per step instance, so --answer resumes it',
  'sid="$(printf \'%s-%s\' "${FLOWBENCH_RUN:-run}" "${FLOWBENCH_STEP:-$agent}" | tr -c \'A-Za-z0-9._-\' \'-\')"',
  'printf \'%s\\n\' "$sid" >"$out/session"',
  'set -- -a -p --session-dir "$(native "$out/pi")" --session-id "$sid" --append-system-prompt "$(native "$role")"',
  '[ -z "$model" ] || set -- "$@" --model "$model"',
  '[ -z "$effort" ] || set -- "$@" --thinking "$effort"',
  '[ -z "$tools" ] || set -- "$@" --tools "$tools"',
  'pi "$@" -- "$(cat "$prompt")" >"$out/last.md"',
];

/** `.pi/prompts/<cmd>.md`: `/cmd <args>` opens the shared entry skill with the arguments. */
function emitPrompt(m: Model, name: string, t: ReturnType<typeof rootTriggers>[number]): FileEntry {
  const root = triggerWf(m, t);
  const so = (f?: string) => O.step(root.wf.id, t.id, f);
  const c = O.compiler('pi-prompt');
  const w = new LineWriter();
  w.add('---', c);
  w.add(`description: ${JSON.stringify(`${endDot(oneLine(m.sub(t.description ?? root.wf.description)) || `Runs ${root.wf.name}`)} Starts the FlowBench workflow "${root.wf.name}".`)}`, so('description'));
  if (t.argumentHint) w.add(`argument-hint: ${JSON.stringify(t.argumentHint)}`, so('argumentHint'));
  w.add('---', c);
  w.add(`Open the skill \`${name}\` (\`.agents/skills/${name}/SKILL.md\`) and follow it, step by step, in this session. The input of the run, what the user typed after /${name}: $ARGUMENTS`, c);
  return entryOf(`payload/pi/prompts/${name}.md`, w);
}

type GuardRule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };

/** Claude Code permission rules as guard rules: Bash(prefix), Read/Edit/Write(glob). Others
 *  are left out (T4). */
export function guardRules(p: Perms): { allow: GuardRule[]; ask: GuardRule[]; deny: GuardRule[] } {
  const conv = (rule: string): GuardRule | undefined => {
    const b = bashPrefix(rule);
    if (b) return { tool: 'Bash', tokens: b.tokens, exact: b.exact, rule };
    const f = /^(Read|Edit|Write)(?:\((.*)\))?$/.exec(rule.trim());
    return f ? { tool: f[1]!, ...(f[2] ? { arg: f[2] } : {}), rule } : undefined;
  };
  const list = (xs: Perms['allow']) => xs.map((x) => conv(x.rule)).filter((x): x is GuardRule => !!x);
  return { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) };
}

/** The guard's runtime, the same for every harness; only RULES and HOOKS differ. Kept free of
 *  value imports from Pi (types only) so a test can load it with a fake API. */
const GUARD_BODY = `
type Ctx = { cwd: string; hasUI: boolean; ui: { confirm(title: string, message: string): Promise<boolean> } };
type Call = { toolName: string; input: Record<string, unknown> };

/** Pi tool → the Claude Code tool name the rules and hook matchers use. */
const CLAUDE_NAME: Record<string, string> = { read: 'Read', edit: 'Edit', write: 'Write', bash: 'Bash', grep: 'Grep', find: 'Glob', ls: 'LS' };

const globRe = (g: string): RegExp =>
  new RegExp('^' + g.replace(/^\\.\\//, '').replace(/[.+^\${}()|[\\]\\\\]/g, '\\\\$&').replace(/\\*\\*\\/?/g, '\\u0000').replace(/\\*/g, '[^/]*').replace(/\\?/g, '[^/]').replace(/\\u0000/g, '.*') + '$');

function rel(cwd: string, p: string): string {
  const r = relative(cwd, resolve(cwd, p)).split(sep).join('/');
  return r || '.';
}

/** The command split at ;, &&, || and |, each part's words. */
const parts = (cmd: string): string[][] =>
  cmd
    .split(/;|&&|\\|\\||\\|/)
    .map((s) => s.trim().split(/\\s+/).filter(Boolean))
    .filter((w) => w.length);

function matches(r: Rule, call: Call, cwd: string): boolean {
  const tool = CLAUDE_NAME[call.toolName] ?? call.toolName;
  if (r.tool === 'Bash') {
    if (tool !== 'Bash' || !r.tokens) return false;
    return parts(String(call.input.command ?? '')).some((w) => r.tokens!.every((t, i) => w[i] === t) && (!r.exact || w.length === r.tokens!.length));
  }
  const fileTools = r.tool === 'Read' ? ['Read'] : ['Edit', 'Write'];
  if (!fileTools.includes(tool)) return false;
  if (!r.arg) return true;
  const path = String(call.input.path ?? call.input.file_path ?? '');
  return globRe(r.arg).test(rel(cwd, path));
}

/** deny > ask > allow (Claude Code's order); undefined = no rule names it (Pi runs it). */
export function decide(call: Call, cwd: string): { decision: 'deny' | 'ask' | 'allow'; rule: string } | undefined {
  for (const d of ['deny', 'ask', 'allow'] as const) {
    const r = RULES[d].find((x) => matches(x, call, cwd));
    if (r) return { decision: d, rule: r.rule };
  }
  return undefined;
}

function runHook(h: Hook, call: Call, cwd: string): { code: number; err: string } {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).stdout.trim() || cwd;
  const input = JSON.stringify({ hook_event_name: h.event, tool_name: CLAUDE_NAME[call.toolName] ?? call.toolName, tool_input: call.input, cwd });
  const r = spawnSync(h.runtime, [join(top, h.script)], { cwd, input, encoding: 'utf8', env: { ...process.env, FLOWBENCH_CWD: cwd } });
  return { code: r.status ?? 1, err: (r.stderr || r.stdout || '').trim() };
}

const hooksFor = (event: Hook['event'], call: Call): Hook[] =>
  HOOKS.filter((h) => h.event === event && h.agent === process.env.FLOWBENCH_AGENT && (!h.matcher || new RegExp('^(?:' + h.matcher + ')$').test(CLAUDE_NAME[call.toolName] ?? call.toolName)));

export default function flowbenchGuard(pi: ExtensionAPI): void {
  pi.on('tool_call', async (event, ctx) => {
    const call: Call = { toolName: event.toolName, input: event.input as Record<string, unknown> };
    const c = ctx as unknown as Ctx;
    const d = decide(call, c.cwd);
    if (d?.decision === 'deny') return { block: true, reason: \`FlowBench: \${d.rule} is not allowed in this harness.\` };
    if (d?.decision === 'ask') {
      if (!c.hasUI) return { block: true, reason: \`FlowBench: \${d.rule} needs a person's yes, and nobody can be asked in this run. Do without it, or report BLOCKED.\` };
      if (!(await c.ui.confirm('FlowBench', \`Allow \${d.rule}?\`))) return { block: true, reason: \`FlowBench: the user said no to \${d.rule}.\` };
    }
    for (const h of hooksFor('PreToolUse', call)) {
      const r = runHook(h, call, c.cwd);
      if (r.code === 2) return { block: true, reason: r.err || \`blocked by the hook \${h.script}\` };
    }
    return undefined;
  });
  pi.on('tool_result', async (event, ctx) => {
    const call: Call = { toolName: event.toolName, input: event.input };
    const notes = hooksFor('PostToolUse', call)
      .map((h) => runHook(h, call, (ctx as unknown as Ctx).cwd))
      .filter((r) => r.code === 2 && r.err);
    if (!notes.length) return undefined;
    return { content: [...event.content, ...notes.map((r) => ({ type: 'text' as const, text: r.err }))] };
  });
}
`;

/** `.pi/extensions/flowbench-guard.ts`. */
export function emitGuard(m: Model, p: Perms): FileEntry {
  const c = O.compiler('pi-guard');
  const w = new LineWriter();
  const hooks = m.usedAgents.flatMap((a) =>
    (a.hooks ?? [])
      .filter((h) => PI_HOOK_EVENTS.includes(h.event) && m.scripts.has(h.script))
      .map((h) => {
        const s = m.scripts.get(h.script)!;
        return { agent: m.agentName(a.name), event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), runtime: s.runtime, script: scriptFile(s) };
      }),
  );
  w.add(`// FlowBench guard for Pi, harness "${m.file.harness.name}" (generated: do not edit; dress again).`, c);
  w.add('// Pi has no permission prompts: this extension blocks the harness\'s deny rules, asks for its ask rules', c);
  w.add('// (and blocks them where nobody can be asked: `pi -p`), and runs the agents\' hooks for the agent that', c);
  w.add('// fb.sh dispatch started (FLOWBENCH_AGENT). Pi loads it only in a trusted project, or with -a.', c);
  w.add("import { spawnSync } from 'node:child_process';", c);
  w.add("import { join, relative, resolve, sep } from 'node:path';", c);
  w.add("import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';", c);
  w.blank(c);
  w.add('type Rule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };', c);
  w.add("type Hook = { agent: string; event: 'PreToolUse' | 'PostToolUse'; matcher?: string; runtime: string; script: string };", c);
  w.blank(c);
  w.add(`export const RULES: { allow: Rule[]; ask: Rule[]; deny: Rule[] } = ${JSON.stringify(guardRules(p))};`, O.compiler('permissions'));
  w.add(`export const HOOKS: Hook[] = ${JSON.stringify(hooks)};`, O.compiler('hooks'));
  w.add(GUARD_BODY.trim(), c);
  return entryOf('payload/pi/extensions/flowbench-guard.ts', w);
}

export const pi: TargetAdapter = {
  id: 'pi',
  orchestration: 'exec',
  emit(m, ctx) {
    const files: FileEntry[] = [];
    const rows = rowsOf(m, ctx.target, (a) => ({ tools: piTools(a) }));
    files.push(emitLauncher(m, ctx.target, { name: 'Pi', bin: 'pi', install: 'npm install -g @earendil-works/pi-coding-agent' }, rows, RUN));
    for (const t of rootTriggers(m)) files.push(emitPrompt(m, commandOf(m, t), t));
    files.push(emitGuard(m, ctx.perms));
    return files;
  },
  check: () => [],
  readme: 'Pi: `/<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/pi/launch.sh` (`pi -p`), with `.agents/skills/`, `.pi/prompts/`, the `.pi/extensions/flowbench-guard.ts` extension and `AGENTS.md`.',
  builtins: { agents: [], commands: PI_BUILTIN_COMMANDS },
};
