/**
 * The runtime of Pi's guard extension (`.pi/extensions/flowbench-guard.ts`), the same in every
 * harness. It runs inside Pi, not in core: nothing imports this file, and it is not core's shipped
 * code (it lives outside `src`). Its own tsconfig type-checks it, and the older lint rules apply:
 * the emitted text is pinned byte for byte by the harness goldens.
 *
 * emitGuard (pi.ts) writes the extension's own head (imports, the Rule and Hook types, and the
 * harness's RULES and HOOKS), then everything below the GUARD BODY line, byte for byte, from
 * src/compile/targets/pi-guard.generated.ts. After changing this file, rewrite that one with
 * `UPDATE_GOLDEN=1 npx vitest run test/compile/targets.test.ts` (in packages/core); the test
 * fails while they differ.
 */
/* eslint-disable no-control-regex -- globRe marks `**` with \u0000 on purpose; the body is emitted as it is, so the rule is off here, in the head. */
// The head emitGuard writes, as stand-ins so the body type-checks here.
import { spawnSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';

/** The part of Pi's ExtensionAPI (@earendil-works/pi-coding-agent) the guard uses. The emitted
 *  file imports the real type; a test type-checks it against Pi when Pi is installed. */
type TextContent = { type: 'text'; text: string };
interface ExtensionAPI {
  on(event: 'session_start', handler: (event: unknown, ctx: unknown) => Promise<void>): void;
  on(event: 'before_agent_start', handler: (event: { systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string } | undefined>): void;
  setActiveTools(names: string[]): void;
  on(event: 'tool_call', handler: (event: { toolName: string; input: unknown }, ctx: unknown) => Promise<{ block: boolean; reason: string } | undefined>): void;
  on(event: 'tool_result', handler: (event: { toolName: string; input: Record<string, unknown>; content: TextContent[] }, ctx: unknown) => Promise<{ content: TextContent[] } | undefined>): void;
}

type Rule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };
type Hook = { agent: string; event: 'PreToolUse' | 'PostToolUse'; matcher?: string; runtime: string; script: string };

export const RULES: { allow: Rule[]; ask: Rule[]; deny: Rule[] } = { allow: [], ask: [], deny: [] };
export const HOOKS: Hook[] = [];
export const TOOLS: Record<string, string[]> = {};

// ──────────────── GUARD BODY: emitted from the next line on ────────────────
type Ctx = { cwd: string; hasUI: boolean; ui: { confirm(title: string, message: string): Promise<boolean> } };
type Call = { toolName: string; input: Record<string, unknown> };

/** Pi tool → the Claude Code tool name the rules and hook matchers use. */
const CLAUDE_NAME: Record<string, string> = { read: 'Read', edit: 'Edit', write: 'Write', bash: 'Bash', grep: 'Grep', find: 'Glob', ls: 'LS' };

const globRe = (g: string): RegExp =>
  new RegExp('^' + g.replace(/^\.\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*') + '$');

function rel(cwd: string, p: string): string {
  const r = relative(cwd, resolve(cwd, p)).split(sep).join('/');
  return r || '.';
}

/** The command split at ;, &&, || and |, each part's words. */
const parts = (cmd: string): string[][] =>
  cmd
    .split(/;|&&|\|\||\|/)
    .map((s) => s.trim().split(/\s+/).filter(Boolean))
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
  // the agent the engine started (ADR-0043): its tools, as its definition lists them (Pi's default set when it lists none)
  pi.on('session_start', async () => {
    const tools = TOOLS[process.env.FLOWBENCH_AGENT ?? ''];
    if (tools) pi.setActiveTools(tools);
  });
  // and its definition, appended to Pi's own system prompt: the text of its role file, which the engine passes as FLOWBENCH_ROLE
  pi.on('before_agent_start', async (event) => {
    const role = process.env.FLOWBENCH_ROLE;
    return role ? { systemPrompt: `${event.systemPrompt}\n\n${role}` } : undefined;
  });
  pi.on('tool_call', async (event, ctx) => {
    const call: Call = { toolName: event.toolName, input: event.input as Record<string, unknown> };
    const c = ctx as unknown as Ctx;
    const d = decide(call, c.cwd);
    if (d?.decision === 'deny') return { block: true, reason: `FlowBench: ${d.rule} is not allowed in this harness.` };
    if (d?.decision === 'ask') {
      if (!c.hasUI) return { block: true, reason: `FlowBench: ${d.rule} needs a person's yes, and nobody can be asked in this run. Do without it, or report BLOCKED.` };
      if (!(await c.ui.confirm('FlowBench', `Allow ${d.rule}?`))) return { block: true, reason: `FlowBench: the user said no to ${d.rule}.` };
    }
    for (const h of hooksFor('PreToolUse', call)) {
      const r = runHook(h, call, c.cwd);
      if (r.code === 2) return { block: true, reason: r.err || `blocked by the hook ${h.script}` };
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
