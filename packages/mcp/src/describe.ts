/** A compact text summary of a workflow file: what an agent reads before it edits. Pure. */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Diagnostic, Step, TriggerStep, WorkflowFile } from '@flowbench/schema';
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

/** The editor sidebar as text: workflows people start (with their command), then sub-workflows,
 *  each with the workflows it uses as blocks indented under it. */
export function structureLines(doc: WorkflowFile): string[] {
  const ns = doc.harness.namespace ?? '';
  const byId = new Map(doc.workflows.map((w) => [w.id, w] as const));
  const triggersOf = (id: string) => (byId.get(id)?.steps ?? []).filter((s): s is TriggerStep => s.kind === 'trigger');
  const started = (id: string) => triggersOf(id).some((t) => t.on !== 'called');
  const label = (id: string): string => {
    const w = byId.get(id);
    if (!w) return `${id} (missing)`;
    const cmds = triggersOf(id).filter((t) => t.on !== 'called').map((t) => `/${ns}${t.command ?? t.id}`);
    return `${id} "${w.name}"${id === doc.root ? ' (main)' : ''}${cmds.length ? ` ${cmds.join(' ')}` : ''}${triggersOf(id).length > 1 ? ` (${triggersOf(id).length} Triggers)` : ''}`;
  };
  const L: string[] = [];
  const tree = (id: string, depth: number, path: string[]) => {
    for (const s of byId.get(id)?.steps ?? []) {
      if (s.kind !== 'workflow') continue;
      if (path.includes(s.workflow)) {
        L.push(`${'  '.repeat(depth + 2)}↳ ${s.workflow} (contains itself)`);
        continue;
      }
      L.push(`${'  '.repeat(depth + 2)}↳ ${label(s.workflow)} as block ${s.id}`);
      tree(s.workflow, depth + 1, [...path, s.workflow]);
    }
  };
  const order = [...doc.workflows].sort((x, y) => Number(y.id === doc.root) - Number(x.id === doc.root));
  const groups: Array<[string, typeof order]> = [
    ['Started workflows (each is a slash command)', order.filter((w) => started(w.id))],
    ['Sub-workflows (run only as a block)', order.filter((w) => !started(w.id))],
  ];
  L.push('Structure:');
  for (const [title, ws] of groups) {
    L.push(`  ${title}:${ws.length ? '' : ' (none)'}`);
    for (const w of ws) {
      L.push(`    ${label(w.id)}`);
      tree(w.id, 1, [w.id]);
    }
  }
  return L;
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
  if (lib.plugins?.length) row('plugins', lib.plugins.map((p) => `${p.name} (${p.servers.map((s) => s.name).join(', ')})`));
  L.push(...structureLines(doc));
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
