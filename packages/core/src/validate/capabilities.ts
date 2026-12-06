/**
 * F27: an agent can do what it is told (ADR-0042). For every agent step, the text its agent reads
 * (its system text, the rules that reach it, its skills and the step's, the step's task and
 * done-when) is read for what it demands, and each demand is held against the tools the agent
 * has. A demand the agent cannot meet is an error: it would only show up mid-run, as an agent that
 * goes looking for a tool, asks for one, or stops.
 *
 * Deterministic and narrow, so it never guesses at prose:
 * - a command to run, written as code (an inline code span whose first word is a command, or a
 *   fenced block marked bash/sh/shell/zsh/console), needs Bash. A command in a sentence that
 *   forbids it ("never run `git push`") demands nothing.
 * - an output the step writes, or a question it may ask the person (a file, decision E3), needs a
 *   tool that writes files: Write or Edit in a workspace that is not read-only (which denies
 *   both), or Bash.
 * - what the step's own design makes the compiler add to a tool list (Skill for its extra skills,
 *   SendMessage for its peers, a tool server's tools for its needs and its agent's plugins) must
 *   not be a tool its agent denies: the platform never overrides a denial. A server's tools are
 *   all denied by `mcp__<server>` or `mcp__<server>__*` (Claude Code's rule forms), in
 *   disallowedTools or permissions.deny; denying one of its tools is the person's choice.
 */
import type { AgentDef, AgentStep, DiagnosticTarget, RuleDef } from '@flowbench/schema';
import { needServerName, needsOf, providersOf } from '../needs/index.js';
import { stepAt, type Ctx } from './context.js';
import { must } from '../fault.js';

/** First words that make a code span a command to run in a shell. */
const COMMANDS = new Set([
  'bash', 'sh', 'zsh', 'pwsh', 'cd', 'git', 'gh', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'node', 'tsx',
  'python', 'python3', 'pip', 'pip3', 'pytest', 'uv', 'poetry', 'make', 'cargo', 'go', 'dotnet', 'mvn', 'gradle',
  'docker', 'kubectl', 'curl', 'wget', 'jq', 'rg', 'grep', 'sed', 'awk', 'cat', 'ls', 'mkdir', 'rm', 'mv', 'cp',
  'fb.sh',
]);
const SHELL_FENCE = /^(bash|sh|shell|zsh|console|shell-session)$/i;
/** A sentence that forbids what it names: its command is not a demand. */
const NEGATION = /\b(never|not|don't|do not|doesn't|mustn't|cannot|can't|no|without|avoid|instead of|rather than)\b/i;

/** Whether a code span is a command: its first word is a known command or a shell script. */
function isCommand(code: string): boolean {
  const first = code.trim().split(/\s+/)[0] ?? '';
  return COMMANDS.has(first.replace(/^\.\//, '')) || /\.sh$/.test(first);
}

/** The first command `text` tells its reader to run (as written), or undefined. */
export function demandedCommand(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // fenced blocks marked as a shell: every non-empty line is a command
  const fence = /^\s*(`{3,}|~{3,})\s*([\w-]*)[^\n]*\n([\s\S]*?)^\s*\1\s*$/gm;
  let m: RegExpExecArray | null;
  let rest = text;
  while ((m = fence.exec(text)) !== null) {
    rest = rest.replace(m[0], '\n');
    if (!SHELL_FENCE.test(m[2] ?? '')) continue;
    const line = (m[3] ?? '').split('\n').map((l) => l.replace(/^\s*\$\s+/, '').trim()).find((l) => l && !l.startsWith('#'));
    if (line) return line;
  }
  // inline code spans, read sentence by sentence so a prohibition is not taken for a demand
  for (const sentence of rest.split(/(?<=[.!?])\s+|\n+/)) {
    for (const span of sentence.matchAll(/`([^`\n]+)`/g)) {
      const code = must(span[1], 'span[1]');
      if (!isCommand(code)) continue;
      if (NEGATION.test(sentence.slice(0, span.index))) continue;
      return code.trim();
    }
  }
  return undefined;
}

/** Whether the agent has one of `tools`: not denied, and listed (no tool list means every tool). */
function has(a: AgentDef, ...tools: string[]): boolean {
  return tools.some((t) => !(a.disallowedTools ?? []).includes(t) && (!a.tools || a.tools.some((x) => x === t || x.startsWith(`${t}(`))));
}

/** The rule of the agent's that denies every tool of the MCP server `server`, if one does. */
export function deniedServer(a: AgentDef, server: string): string | undefined {
  const all = new Set([`mcp__${server}`, `mcp__${server}__*`]);
  return [...(a.disallowedTools ?? []), ...(a.permissions?.deny ?? [])].find((r) => all.has(r.trim()));
}

const BASH_FIX = (agent: string) => `Give agent "${agent}" the Bash tool, or say it without a command (the engine runs the workflow's scripts and checks itself).`;

export function checkCapabilities(ctx: Ctx): void {
  const lib = ctx.file.library;
  const reaches = (r: RuleDef, agent: string) => r.appliesTo === '*' || r.appliesTo.includes(agent);
  // what an agent reads wherever it runs: reported once per agent and text
  lib.agents.forEach((a, ai) => {
    // its plugins' servers: the compiler gives it their tools, which it must not deny
    (a.plugins ?? []).forEach((name, pi) => {
      for (const server of lib.plugins?.find((p) => p.name === name)?.servers ?? []) {
        const rule = deniedServer(a, server.name);
        if (rule !== undefined)
          ctx.report('F27', { entity: { kind: 'agent', name: a.name }, pointer: `/library/agents/${ai}/plugins/${pi}` }, `Agent "${a.name}" uses plugin "${name}", but it denies its server's tools (${rule}), so it cannot use them. Remove ${rule} from its denied tools, or the plugin from the agent.`);
      }
    });
    if (has(a, 'Bash')) return;
    const at = (pointer: string): DiagnosticTarget => ({ entity: { kind: 'agent', name: a.name }, pointer });
    const report = (where: string, cmd: string, target: DiagnosticTarget): void => {
      ctx.report('F27', target, `${where} tells agent "${a.name}" to run \`${cmd}\`, but it has no Bash tool, so it cannot. ${BASH_FIX(a.name)}`);
    };
    const sys = demandedCommand(a.system);
    if (sys) report('Its system prompt', sys, at(`/library/agents/${ai}/system`));
    lib.rules.forEach((r, ri) => {
      if (!reaches(r, a.name)) return;
      const cmd = demandedCommand(r.text);
      if (cmd) report(`Rule "${r.name}"`, cmd, { entity: { kind: 'rule', name: r.name }, pointer: `/library/rules/${ri}/text` });
    });
    for (const k of a.skills ?? []) {
      const i = lib.skills.findIndex((x) => x.name === k);
      const cmd = demandedCommand(lib.skills[i]?.instructions);
      if (cmd) report(`Skill "${k}"`, cmd, { entity: { kind: 'skill', name: k }, pointer: `/library/skills/${i}/instructions` });
    }
  });

  // what one step adds: its task, done-when, its own rules and skills, and the outputs it writes
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      const a = ctx.agents.get(s.agent);
      if (!a) continue; // F1 names it
      checkStep(ctx, a, s, (tail) => stepAt(wf, wi, s, tail), ctx.ports.get(wf.id)?.get(s.id)?.outputs.length ?? 0, reaches);
    }
  }
}

function checkStep(ctx: Ctx, a: AgentDef, s: AgentStep, at: (tail: string) => DiagnosticTarget, outputs: number, reaches: (r: RuleDef, agent: string) => boolean): void {
  const lib = ctx.file.library;
  if (!has(a, 'Bash')) {
    const report = (where: string, cmd: string, target: DiagnosticTarget): void => {
      ctx.report('F27', target, `${where} tells "${s.name}" to run \`${cmd}\`, but its agent "${a.name}" has no Bash tool, so it cannot. ${BASH_FIX(a.name)}`);
    };
    const task = demandedCommand(s.task);
    if (task) report(`The task of "${s.name}"`, task, at('/task'));
    (s.doneWhen ?? []).forEach((d, j) => {
      const cmd = demandedCommand(d.text);
      if (cmd) report(`A done-when of "${s.name}"`, cmd, at(`/doneWhen/${j}/text`));
    });
    for (const name of s.rules ?? []) {
      const r = ctx.rules.get(name);
      if (!r || reaches(r, a.name)) continue; // the agent's own rules are reported once, on the agent
      const cmd = demandedCommand(r.text);
      if (cmd) report(`Rule "${r.name}"`, cmd, at('/rules'));
    }
    for (const k of s.skills ?? []) {
      if ((a.skills ?? []).includes(k)) continue;
      const cmd = demandedCommand(lib.skills.find((x) => x.name === k)?.instructions);
      if (cmd) report(`Skill "${k}"`, cmd, at('/skills'));
    }
  }
  // what the step's own design needs, which the compiler adds to a tool list: never against a denial
  const denied = (t: string) => (a.disallowedTools ?? []).includes(t);
  if ((s.skills ?? []).length && denied('Skill'))
    ctx.report('F27', at('/skills'), `"${s.name}" gives its agent extra skills, but agent "${a.name}" denies the Skill tool, so it cannot use them. Remove Skill from its disallowed tools, or the skills from the step.`);
  // a need's servers go by the need's name in the step's session (needServerName)
  for (const n of needsOf(s)) {
    const count = Math.max(1, ...providersOf(ctx.file, n.capability).map((p) => p.servers.length));
    const rule = Array.from({ length: count }, (_, i) => deniedServer(a, needServerName(n.capability, i))).find((r) => r !== undefined);
    if (rule !== undefined)
      ctx.report('F27', at('/needs'), `"${s.name}" needs a ${n.capability}, but its agent "${a.name}" denies its tools (${rule}), so it cannot use the one the repo picks. Remove ${rule} from its denied tools, or the need from the step.`);
  }
  if ((s.peers ?? []).length && denied('SendMessage'))
    ctx.report('F27', at('/peers'), `"${s.name}" has peers to talk to, but agent "${a.name}" denies the SendMessage tool, so it cannot. Remove SendMessage from its disallowed tools, or the peers.`);
  // a file is written with Write or Edit (a read-only workspace denies both), or from the shell
  const writes = (a.workspace !== 'readonly' && has(a, 'Write', 'Edit')) || has(a, 'Bash');
  if (s.canAskHuman && !writes)
    ctx.report('F27', at('/canAskHuman'), `"${s.name}" may ask the person, which it does by writing its question to a file, but its agent "${a.name}" cannot write a file. Give "${a.name}" the Write tool, or turn asking off.`);
  if (outputs > 0 && !writes) {
    const why = a.workspace === 'readonly' ? 'works read-only and has no Bash' : 'has none of Write, Edit or Bash';
    ctx.report('F27', at('/agent'), `"${s.name}" must write its outputs, but its agent "${a.name}" ${why}, so it cannot write a file. Give "${a.name}" the Write tool${a.workspace === 'readonly' ? ' and a workspace that is not read-only' : ''}.`);
  }
}
