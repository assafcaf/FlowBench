/** Human output for `flowbench`: one summary line first, then one line per item. Pure. */
import { diagnosticLine, type TreeDiff } from '@flowbench/core';
import type { Diagnostic, DressAction, DressPlan } from '@flowbench/schema';

/** The one-line diagnostic formatter lives in core (the MCP server uses it too). */
export { diagnosticLine, whereOf } from '@flowbench/core';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function diagnosticsSummary(file: string, diags: Diagnostic[]): string {
  const e = diags.filter((d) => d.level === 'error').length;
  const w = diags.length - e;
  if (!diags.length) return `${file}: valid, no problems.`;
  return `${file}: ${e ? plural(e, 'error') : 'valid'}${w ? `, ${plural(w, 'warning')}` : ''}.`;
}

export function validateLines(file: string, diags: Diagnostic[]): string[] {
  const sorted = [...diags].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  return [diagnosticsSummary(file, diags), ...sorted.map(diagnosticLine)];
}

export const LABEL: Record<DressAction, string> = {
  create: 'CREATE', update: 'UPDATE', skip: 'SKIP', merge: 'MERGE', conflict: 'CONFLICT',
  keep: 'KEEP', delete: 'DELETE', orphan: 'ORPHAN', backup: 'BACKUP',
};

/** The counts of a plan, e.g. "+12 new · ~1 changed · -0 removed · 2 kept · 3 unchanged". */
export function planCounts(p: DressPlan): string {
  const s = p.summary;
  const parts = [
    `+${s.create} new`,
    `~${s.update + s.merge + s.backup} changed`,
    `-${s.delete} removed`,
    `${s.keep + s.orphan} kept`,
    `${s.skip} unchanged`,
  ];
  if (s.conflict) parts.push(plural(s.conflict, 'conflict'));
  return parts.join(' · ');
}

/** Summary line, then a line per step that does something (skips are left out), then blockers. */
export function planLines(mode: 'dress' | 'undress', target: string, p: DressPlan): string[] {
  const h = `${p.harness.name} ${p.harness.version}`;
  const head =
    mode === 'dress'
      ? `Dress ${target} with ${h}${p.previous && (p.previous.version !== p.harness.version || p.previous.hash !== p.harness.hash) ? ` (dressed now: ${p.previous.version})` : ''}: ${planCounts(p)}`
      : `Undress ${target}${p.harness.name ? ` (${h})` : ''}: ${planCounts(p)}`;
  const lines = [head];
  for (const st of p.steps) {
    if (st.action === 'skip') continue;
    const why = ['conflict', 'orphan', 'keep', 'backup'].includes(st.action) ? `: ${st.reason}` : '';
    lines.push(`${LABEL[st.action]} ${st.path}${why}`);
  }
  for (const n of p.needs ?? []) {
    if (n.value) lines.push(`USES ${n.need}: ${n.value}`);
    else lines.push(`NEEDS ${n.need}: pick one of ${n.choices.join(', ') || '(no plugin provides it)'} with --use ${n.need}=<plugin>${n.optional ? ' (optional: its steps run without it)' : '; a run asks for it otherwise'}`);
  }
  for (const b of p.blockers) lines.push(`BLOCKED ${b}`);
  return lines;
}

/** Summary line, then `+ ~ -` per harness file (with its target path for payload files). */
export function diffLines(a: string, b: string, d: TreeDiff): string[] {
  const s = d.summary;
  const head = d.same
    ? `${a} and ${b} compile to the same harness (${plural(s.unchanged, 'file')}).`
    : `${a} → ${b}: +${s.added} added · ~${s.changed} changed · -${s.removed} removed · ${s.unchanged} unchanged`;
  return [
    head,
    ...d.entries.map((e) => `${e.mark} ${e.path}${e.target ? ` → ${e.target}` : ''}${e.modeOnly ? ' (only the executable bit)' : ''}`),
  ];
}
