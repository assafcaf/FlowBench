/**
 * What the exec targets (Codex, Pi) have in common: model and effort per target, the Bash rule
 * parser for their permission files, and the launcher skeleton that `fb.sh dispatch` calls
 * (docs/fb-sh-contract.md v4: `launch.sh --info <agent>` and `launch.sh <agent> <prompt> <dir>`).
 * Pure: no knowledge of a CLI's flags beyond what each adapter passes in.
 */
import type { AgentDef, Effort, FileEntry, TargetId } from '@flowbench/schema';
import { LineWriter } from '../../text/index.js';
import { entryOf } from '../files.js';
import { O, type Model } from '../model.js';
import type { ResolvedTarget } from './config.js';

/** Effort words each CLI takes (Codex model_reasoning_effort; Pi --thinking). */
const EFFORT: Record<Exclude<TargetId, 'claude'>, Record<Effort, string>> = {
  codex: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
  pi: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
};

/** The model an agent runs with on target t: the agent's own `models[t]`, else the target's
 *  alias map applied to `model`, else (Pi only) `model` itself, which Pi matches as a pattern;
 *  undefined = the CLI's default (T2). */
export function modelFor(a: Pick<AgentDef, 'model' | 'models'>, t: Pick<ResolvedTarget, 'id' | 'models'>): string | undefined {
  const own = a.models?.[t.id];
  if (own) return own;
  if (!a.model || a.model === 'inherit') return undefined;
  return t.models[a.model] ?? (t.id === 'pi' ? a.model : undefined);
}

export function effortFor(a: Pick<AgentDef, 'effort'>, t: Pick<ResolvedTarget, 'id' | 'effort'>): string | undefined {
  if (!a.effort || t.id === 'claude') return undefined;
  return t.effort[a.effort] ?? EFFORT[t.id][a.effort];
}

/** A Claude Code `Bash(...)` rule as a command prefix: `Bash(git diff *)`, `Bash(git diff:*)`
 *  and `Bash(git status)` → tokens; undefined when it cannot be one (a wildcard or quote
 *  inside, or bare `Bash`); `null` when it is not a Bash rule at all. */
export function bashPrefix(rule: string): { tokens: string[]; exact: boolean } | undefined | null {
  const m = /^Bash(?:\((.*)\))?$/.exec(rule.trim());
  if (!m) return null;
  let body = (m[1] ?? '').trim();
  if (!body) return undefined;
  let exact = true;
  if (/(?::\*| \*)$/.test(body)) {
    body = body.replace(/(?::\*| \*)$/, '').trim();
    exact = false;
  }
  const tokens = body.split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.some((t) => /[*?"'`$\\[\]]/.test(t))) return undefined;
  return { tokens, exact };
}

/** Single-quoted for bash. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export interface LaunchRow {
  agent: string;
  model?: string;
  effort?: string;
  workspace: 'main' | 'worktree' | 'readonly';
  /** Target-specific columns, e.g. sandbox (Codex) or tools (Pi). */
  extra: Record<string, string>;
}

/** The rows of every agent this harness launches, in library order. */
export function rowsOf(m: Model, t: ResolvedTarget, extra: (a: AgentDef) => Record<string, string>): LaunchRow[] {
  return m.usedAgents.map((a) => ({
    agent: m.agentName(a.name),
    model: modelFor(a, t),
    effort: effortFor(a, t),
    workspace: a.workspace === 'worktree' ? 'worktree' : a.workspace === 'readonly' ? 'readonly' : 'main',
    extra: extra(a),
  }));
}

/**
 * `.flowbench/targets/<t>/launch.sh`: the agent table, `--info`, argument checks and the CLI
 * check; `run` is the target's own lines, which see `$agent $prompt $out $top $role $model
 * $effort $workspace` plus each extra column as a variable, and must end with the CLI's exit
 * code as their status.
 */
export function emitLauncher(m: Model, t: ResolvedTarget, cli: { name: string; bin: string; install: string }, rows: LaunchRow[], run: string[]): FileEntry {
  const c = O.compiler(`launcher-${t.id}`);
  const w = new LineWriter();
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r.extra)))];
  w.add('#!/usr/bin/env bash', c);
  w.add(`# FlowBench launcher for ${cli.name}, harness "${m.file.harness.name}" (generated: do not edit; dress again).`, c);
  w.add('# fb.sh dispatch runs it in the step\'s working directory:', c);
  w.add('#   launch.sh --info <agent>                        key=value lines (exit 1: no such agent)', c);
  w.add('#   launch.sh <agent> <prompt-file> <session-dir>   runs the step; leaves <session-dir>/last.md', c);
  w.add('set -u', c);
  w.add('top="$(cd "$(dirname "$0")/../../.." && pwd)"', c);
  w.add('row() {', c);
  w.add('  case "$1" in', c);
  for (const r of rows) {
    const vals = [`model=${shq(r.model ?? '')}`, `effort=${shq(r.effort ?? '')}`, `workspace=${shq(r.workspace)}`, ...cols.map((k) => `${k}=${shq(r.extra[k] ?? '')}`)];
    w.add(`    ${shq(r.agent)}) ${vals.join('; ')} ;;`, O.ent('agent', m.usedAgents.find((a) => m.agentName(a.name) === r.agent)?.name ?? r.agent));
  }
  w.add('    *) return 1 ;;', c);
  w.add('  esac', c);
  w.add('}', c);
  w.add('if [ "${1:-}" = --info ]; then', c);
  w.add('  row "${2:-}" || exit 1', c);
  w.add(`  printf 'workspace=%s\\nmodel=%s\\neffort=%s\\n' "$([ "$workspace" = worktree ] && echo worktree || echo main)" "$model" "$effort"`, c);
  w.add('  exit 0', c);
  w.add('fi', c);
  w.add('[ $# -eq 3 ] || { echo "usage: launch.sh <agent> <prompt-file> <session-dir>" >&2; exit 2; }', c);
  w.add('agent="$1"; prompt="$2"; out="$3"', c);
  w.add('row "$agent" || { echo "launch.sh: there is no agent \\"$agent\\" in this harness" >&2; exit 2; }', c);
  w.add('role="$top/.flowbench/agents/$agent.md"', c);
  w.add(`command -v ${cli.bin} >/dev/null 2>&1 || { echo "${cli.name} is not on PATH: ${cli.install}" >&2; exit 127; }`, c);
  for (const l of run) w.add(l, c);
  return entryOf(`payload/flowbench/targets/${t.id}/launch.sh`, w, true);
}
