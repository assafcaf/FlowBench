/**
 * Pi (docs/research/harness-targets.md §2): `.pi/extensions/flowbench-guard.ts`, which blocks
 * the deny rules, asks for the ask rules (blocks them when nobody can be asked) and runs the
 * agents' PreToolUse/PostToolUse hooks. Roles and skills are the shared exec layer.
 */
import type { AgentDef, FileEntry } from '@flowbench/schema';
import { LineWriter } from '../../text/index.js';
import { entryOf } from '../files.js';
import type { Perms } from '../perms.js';
import { O, type Model } from '../model.js';
import { scriptFile } from '../paths.js';
import { PI_BUILTIN_COMMANDS, PI_HOOK_EVENTS, PI_TOOLS } from './caps.js';
import { bashPrefix } from './exec.js';
import { GUARD_BODY } from './pi-guard.generated.js';
import type { TargetAdapter } from './types.js';
import { must } from '../../fault.js';

/** Pi's tools for an agent: its tools mapped, less its disallowed ones, read-only ones without edit
 *  and write; undefined = Pi's default set (the agent restricts nothing). Nothing is added for the
 *  platform (ADR-0042), so a list may be empty: then the agent has no tools on Pi. */
export function piToolList(a: AgentDef): string[] | undefined {
  const ro = a.workspace === 'readonly';
  const denied = new Set((a.disallowedTools ?? []).map((t) => PI_TOOLS[t]).filter((t): t is string => t !== undefined));
  if (!a.tools && !ro && !denied.size) return undefined;
  const out: string[] = [];
  for (const t of a.tools ?? Object.keys(PI_TOOLS)) {
    const p = PI_TOOLS[t];
    if (p && !out.includes(p) && !denied.has(p) && !(ro && (p === 'edit' || p === 'write'))) out.push(p);
  }
  return out;
}

/** The same as Pi's `--tools` value; empty = Pi's default set. */
export const piTools = (a: AgentDef): string => piToolList(a)?.join(',') ?? '';


type GuardRule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };

/** Claude Code permission rules as guard rules: Bash(prefix), Read/Edit/Write(glob). Others
 *  are left out (T4). */
export function guardRules(p: Perms): { allow: GuardRule[]; ask: GuardRule[]; deny: GuardRule[] } {
  const conv = (rule: string): GuardRule | undefined => {
    const b = bashPrefix(rule);
    if (b) return { tool: 'Bash', tokens: b.tokens, exact: b.exact, rule };
    const f = /^(Read|Edit|Write)(?:\((.*)\))?$/.exec(rule.trim());
    return f ? { tool: must(f[1], 'f[1]'), ...(f[2] ? { arg: f[2] } : {}), rule } : undefined;
  };
  const list = (xs: Perms['allow']) => xs.map((x) => conv(x.rule)).filter((x): x is GuardRule => !!x);
  return { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) };
}

/** `.pi/extensions/flowbench-guard.ts`: this head, then the runtime in packages/core/pi-guard/pi-guard.runtime.ts (the
 *  same for every harness; embedded as text by pi-guard.generated.ts). */
export function emitGuard(m: Model, p: Perms): FileEntry {
  const c = O.compiler('pi-guard');
  const w = new LineWriter();
  const hooks = m.usedAgents.flatMap((a) =>
    (a.hooks ?? [])
      .filter((h) => PI_HOOK_EVENTS.includes(h.event) && m.scripts.has(h.script))
      .map((h) => {
        const s = must(m.scripts.get(h.script), 'm.scripts.get(h.script)');
        return { agent: m.agentName(a.name), event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), runtime: s.runtime, script: scriptFile(s) };
      }),
  );
  w.add(`// FlowBench guard for Pi, harness "${m.file.harness.name}" (generated: do not edit; dress again).`, c);
  w.add('// Pi has no permission prompts: this extension blocks the harness\'s deny rules, asks for its ask rules', c);
  w.add('// (and blocks them where nobody can be asked: `pi -p`), and runs the agents\' hooks for the agent that', c);
  w.add('// the engine started (FLOWBENCH_AGENT); it gives that agent its tools and appends its definition', c);
  w.add('// (FLOWBENCH_ROLE) to Pi\'s system prompt. Pi loads it only in a trusted project, or with -a.', c);
  w.add("import { spawnSync } from 'node:child_process';", c);
  w.add("import { join, relative, resolve, sep } from 'node:path';", c);
  w.add("import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';", c);
  w.blank(c);
  w.add('type Rule = { tool: string; arg?: string; tokens?: string[]; exact?: boolean; rule: string };', c);
  w.add("type Hook = { agent: string; event: 'PreToolUse' | 'PostToolUse'; matcher?: string; runtime: string; script: string };", c);
  w.blank(c);
  w.add(`export const RULES: { allow: Rule[]; ask: Rule[]; deny: Rule[] } = ${JSON.stringify(guardRules(p))};`, O.compiler('permissions'));
  w.add(`export const HOOKS: Hook[] = ${JSON.stringify(hooks)};`, O.compiler('hooks'));
  const tools = Object.fromEntries(m.usedAgents.flatMap((a) => {
    const list = piToolList(a);
    return list === undefined ? [] : [[m.agentName(a.name), list] as const];
  }));
  w.add(`export const TOOLS: Record<string, string[]> = ${JSON.stringify(tools)};`, O.compiler('tools'));
  w.add(GUARD_BODY.trim(), c);
  return entryOf('payload/pi/extensions/flowbench-guard.ts', w);
}

export const pi: TargetAdapter = {
  id: 'pi',
  orchestration: 'exec',
  emit(m, ctx) {
    const files: FileEntry[] = [];
    files.push(emitGuard(m, ctx.perms));
    return files;
  },
  check: () => [],
  readme: 'Pi: the agents\' roles (`.flowbench/agents/`), `.agents/skills/` and the `.pi/extensions/flowbench-guard.ts` extension.',
  builtins: { agents: [], commands: PI_BUILTIN_COMMANDS },
};
