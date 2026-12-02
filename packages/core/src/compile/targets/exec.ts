/**
 * What the exec targets (Codex, Pi) have in common: model and effort per target and the Bash
 * rule parser for their permission files. Pure.
 */
import type { AgentDef, Effort, TargetId } from '@flowbench/schema';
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
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
