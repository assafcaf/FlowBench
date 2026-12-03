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
    files.push(emitGuard(m, ctx.perms));
    return files;
  },
  check: () => [],
  readme: 'Pi: the agents\' roles (`.flowbench/agents/`), `.agents/skills/` and the `.pi/extensions/flowbench-guard.ts` extension.',
  builtins: { agents: [], commands: PI_BUILTIN_COMMANDS },
};
