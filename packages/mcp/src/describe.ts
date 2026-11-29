/** A compact text summary of a workflow file: what an agent reads before it edits. Pure. */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Diagnostic, Step, WorkflowFile } from '@flowbench/schema';
import { diagnosticLine } from '@flowbench/cli';
import { endText } from './ops.js';

const ports = (ps: EffectivePort[]): string => ps.map((p) => `${p.name}${p.artifact ? `:${p.artifact}` : ''}${p.required ? '' : '?'}`).join(' ');
const portsOut = (ps: EffectivePort[]): string => ps.map((p) => `${p.name}${p.artifact ? `:${p.artifact}` : ''}`).join(' ');
const short = (t: string | undefined, n = 70): string => {
  const s = (t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

function stepDetail(s: Step): string {
  switch (s.kind) {
    case 'trigger':
      return `on ${s.on}${s.command ? ` /${s.command}` : ''}`;
    case 'agent':
      return `agent=${s.agent}${s.task ? ` task="${short(s.task, 50)}"` : ' (no task yet)'}${s.doneWhen?.length ? ` doneWhen=${s.doneWhen.map((d) => (d.judgedBy ? `${short(d.text, 30)}|${d.judgedBy}` : short(d.text, 30))).join('; ')}` : ''}`;
    case 'script':
    case 'check':
      return `script=${s.script}`;
    case 'gate':
      return `question="${short(s.question, 50)}"`;
    case 'workflow':
      return `runs ${s.workflow}`;
    case 'end':
      return `result=${s.result ?? 'success'}`;
  }
}

export function describe(doc: WorkflowFile, diags: Diagnostic[]): string {
  const L: string[] = [];
  const h = doc.harness;
  L.push(`Harness ${h.name} ${h.version}${h.namespace ? ` (namespace ${h.namespace})` : ''}: ${short(h.description, 120) || '(no description)'}`);
  if (doc.params?.length) L.push(`Params: ${doc.params.map((p) => `${p.name} (${p.scope}${p.value !== undefined ? ` = ${p.value}` : ''})`).join(', ')}`);
  L.push('Library:');
  const lib = doc.library;
  const row = (label: string, items: string[]) => L.push(`  ${label}: ${items.length ? items.join(', ') : '(none)'}`);
  row('agents', lib.agents.map((a) => `${a.name} (${a.model ?? 'inherit'})`));
  row('skills', lib.skills.map((s) => s.name));
  row('rules', lib.rules.map((r) => `${r.name} → ${r.appliesTo === '*' ? 'every agent' : r.appliesTo.join('/')}`));
  row('artifacts', lib.artifacts.map((a) => `${a.name} (${a.format})`));
  row('scripts', lib.scripts.map((s) => `${s.name} (${s.runtime})`));
  for (const wf of doc.workflows) {
    L.push(`Workflow ${wf.id} "${wf.name}"${wf.id === doc.root ? ' (root)' : ''}`);
    const ps = workflowPorts(wf, lib);
    L.push('  steps:');
    for (const s of wf.steps) {
      const p = ps.get(s.id);
      const io = [p?.inputs.length ? `in: ${ports(p.inputs)}` : '', p?.outputs.length ? `out: ${portsOut(p.outputs)}` : ''].filter(Boolean).join('  ');
      L.push(`    ${s.id} · ${s.kind} "${s.name}" ${stepDetail(s)}${io ? `  ${io}` : ''}`);
    }
    L.push('  connections:' + (wf.connections.length ? '' : ' (none)'));
    for (const c of wf.connections) {
      const extra = [
        c.maxAttempts !== undefined ? `max ${c.maxAttempts}` : '',
        c.onExhausted ? `then ${c.onExhausted}` : '',
        c.forEach ? `forEach ${c.forEach}` : '',
        c.fanOut ? `fanOut ${c.fanOut}` : '',
        c.join ? `join ${c.join}` : '',
      ].filter(Boolean);
      L.push(`    ${c.id} ${c.kind} ${endText(c.from)} → ${endText(c.to)}${extra.length ? ` (${extra.join(', ')})` : ''}`);
    }
  }
  const e = diags.filter((d) => d.level === 'error').length;
  L.push(`Checks: ${e} error${e === 1 ? '' : 's'}, ${diags.length - e} warning${diags.length - e === 1 ? '' : 's'}`);
  for (const d of diags) L.push(`  ${diagnosticLine(d)}`);
  return L.join('\n');
}
