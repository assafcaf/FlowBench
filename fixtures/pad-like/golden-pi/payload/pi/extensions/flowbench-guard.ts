// FlowBench guard for Pi, harness "ship" (generated: do not edit; dress again).
// Pi has no permission prompts: this extension blocks the harness's deny rules, asks for its ask rules
// (and blocks them where nobody can be asked: `pi -p`), and runs the agents' hooks for the agent that
// its launcher started (`--flowbench-agent`, `.pi/flowbench-agents/<agent>`), and gives that agent its
// tools. Pi loads it only in a trusted project, or with -a.
import { spawnSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

type Rule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };
type Hook = { agent: string; event: 'PreToolUse' | 'PostToolUse'; matcher?: string; runtime: string; script: string };

export const RULES: { allow: Rule[]; ask: Rule[]; deny: Rule[] } = {"allow":[{"tool":"Bash","tokens":["git","status"],"exact":true,"rule":"Bash(git status)"},{"tool":"Bash","tokens":["git","diff"],"exact":false,"rule":"Bash(git diff *)"},{"tool":"Bash","tokens":["git","add"],"exact":false,"rule":"Bash(git add *)"},{"tool":"Bash","tokens":["git","commit"],"exact":false,"rule":"Bash(git commit *)"}],"ask":[],"deny":[{"tool":"Edit","arg":".flowbench/**","rule":"Edit(.flowbench/**)"},{"tool":"Write","arg":".flowbench/**","rule":"Write(.flowbench/**)"},{"tool":"Bash","tokens":["git","push"],"exact":false,"rule":"Bash(git push *)"}]};
export const HOOKS: Hook[] = [{"agent":"owner","event":"PreToolUse","matcher":"Edit|Write","runtime":"bash","script":".flowbench/scripts/no-main-branch.sh"}];
export const TOOLS: Record<string, string[]> = {"spec-writer":["read","grep","find","write"],"planner":["read","grep","find","write"],"test-designer":["read","grep","find","write","edit","bash"],"owner":["read","edit","write","bash","grep","find"]};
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

/** The flag the harness's launcher for an agent passes (`.pi/flowbench-agents/<agent>`): which agent this Pi is. */
const AGENT_FLAG = 'flowbench-agent';

const hooksFor = (event: Hook['event'], call: Call, agent: string | undefined): Hook[] =>
  HOOKS.filter((h) => h.event === event && h.agent === agent && (!h.matcher || new RegExp('^(?:' + h.matcher + ')$').test(CLAUDE_NAME[call.toolName] ?? call.toolName)));

export default function flowbenchGuard(pi: ExtensionAPI): void {
  // which agent this Pi is: the harness's launcher for that agent says so on Pi's own command line
  // (QA P15-5: by construction, never by an environment variable); its role reaches Pi there too
  // (`--append-system-prompt`)
  pi.registerFlag(AGENT_FLAG, { type: 'string', description: 'The FlowBench agent this Pi runs as (set by its launcher in .pi/flowbench-agents/).' });
  const agent = (): string | undefined => {
    const v = pi.getFlag(AGENT_FLAG);
    return typeof v === 'string' && v !== '' ? v : undefined;
  };
  // its tools, as its definition lists them (Pi's default set when it lists none)
  pi.on('session_start', async () => {
    const tools = TOOLS[agent() ?? ''];
    if (tools) pi.setActiveTools(tools);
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
    for (const h of hooksFor('PreToolUse', call, agent())) {
      const r = runHook(h, call, c.cwd);
      if (r.code === 2) return { block: true, reason: r.err || `blocked by the hook ${h.script}` };
    }
    return undefined;
  });
  pi.on('tool_result', async (event, ctx) => {
    const call: Call = { toolName: event.toolName, input: event.input };
    const notes = hooksFor('PostToolUse', call, agent())
      .map((h) => runHook(h, call, (ctx as unknown as Ctx).cwd))
      .filter((r) => r.code === 2 && r.err);
    if (!notes.length) return undefined;
    return { content: [...event.content, ...notes.map((r) => ({ type: 'text' as const, text: r.err }))] };
  });
}
