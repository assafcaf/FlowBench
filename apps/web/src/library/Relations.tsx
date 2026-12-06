/**
 * How a Library entity relates to the rest of the project. On its page that is said once (round 3):
 * a "Used in" side list (Backstage relations, GitHub's "Used by"), one row per block with its
 * relation word ("runs it", "reads change"), the Library entries that point at it, and the file it
 * becomes. What it points at (skills, rules, a validator) is in its definition list.
 */
import type { Diagnostic, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useRef, useState } from 'react';
import { compileDoc } from '../preview/compile';
import { editor, useEditor } from '../store/editor';
import { addStep, entityOf, usagesOf, wfOf, type Usage } from '../store/ops';
import { href } from '../store/route';
import { Chip, StepChip } from '../ui/Chip';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { Popover } from '../ui/layer';
import { STEP, type EntityKind } from '../ui/types';
import { scriptTarget } from './content';

export type Ref = { kind: EntityKind; name: Slug; via: string };

/** Library entities that point at this one (agents with a skill, rules checked by a script…). */
export function referencedBy(doc: WorkflowFile, kind: EntityKind, name: Slug): Ref[] {
  const L = doc.library;
  const out: Ref[] = [];
  if (kind === 'skill') for (const a of L.agents) if (a.skills?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'preloads it' });
  if (kind === 'rule') for (const a of L.agents) if (a.rules?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'follows it' });
  if (kind === 'plugin') for (const a of L.agents) if (a.plugins?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'uses its tools' });
  if (kind === 'script') {
    for (const r of L.rules) if (r.check === name) out.push({ kind: 'rule', name: r.name, via: 'checks with it' });
    for (const a of L.artifacts) if (a.validator === name) out.push({ kind: 'artifact', name: a.name, via: 'validates with it' });
    for (const a of L.agents) if (a.hooks?.some((h) => h.script === name)) out.push({ kind: 'agent', name: a.name, via: 'runs it on a hook' });
  }
  return out;
}

/** What this entity points at in the Library (the other direction). */
export function referencesOf(doc: WorkflowFile, kind: EntityKind, name: Slug): Ref[] {
  const e = entityOf(doc, kind, name);
  if (!e) return [];
  const out: Ref[] = [];
  const L = doc.library;
  if (kind === 'agent') {
    const a = L.agents.find((x) => x.name === name)!;
    for (const s of a.skills ?? []) out.push({ kind: 'skill', name: s, via: 'preloads' });
    for (const r of a.rules ?? []) out.push({ kind: 'rule', name: r, via: 'follows' });
    for (const p of a.plugins ?? []) out.push({ kind: 'plugin', name: p, via: 'uses' });
    for (const r of L.rules) if (!a.rules?.includes(r.name) && (r.appliesTo === '*' || r.appliesTo.includes(name))) out.push({ kind: 'rule', name: r.name, via: r.appliesTo === '*' ? 'applies to every agent' : 'applies to it' });
    for (const h of a.hooks ?? []) if (!out.some((o) => o.kind === 'script' && o.name === h.script)) out.push({ kind: 'script', name: h.script, via: `on ${h.event}` });
  }
  if (kind === 'rule') {
    const r = L.rules.find((x) => x.name === name)!;
    if (r.check) out.push({ kind: 'script', name: r.check, via: 'checked by' });
    if (r.appliesTo !== '*') for (const a of r.appliesTo) out.push({ kind: 'agent', name: a, via: 'applies to' });
  }
  if (kind === 'artifact') {
    const a = L.artifacts.find((x) => x.name === name)!;
    if (a.validator) out.push({ kind: 'script', name: a.validator, via: 'validated by' });
  }
  return out;
}

/** Problems the checks pin on this Library entity. */
export const problemsOf = (ds: Diagnostic[], kind: EntityKind, name: Slug): Diagnostic[] => ds.filter((d) => d.at.entity?.kind === kind && d.at.entity.name === name);

/** The blocks wired straight before and after one block (waking connections only; loops are
 *  "go back", not the flow). */
export function neighbours(doc: WorkflowFile, wf: Slug, step: Slug): { before: Step[]; after: Step[] } {
  const w = wfOf(doc, wf);
  if (!w) return { before: [], after: [] };
  const at = (id: Slug) => w.steps.find((s) => s.id === id);
  const before = new Set<Slug>();
  const after = new Set<Slug>();
  for (const c of w.connections) {
    if (c.kind === 'loop') continue;
    if (c.to.step === step && c.from.step !== step) before.add(c.from.step);
    if (c.from.step === step && c.to.step !== step) after.add(c.to.step);
  }
  const pick = (ids: Set<Slug>) => [...ids].map(at).filter((s): s is Step => !!s);
  return { before: pick(before), after: pick(after) };
}

/** Files in the compiled harness this entity becomes (their repository paths). */
export function becomesOf(doc: WorkflowFile, kind: EntityKind, name: Slug): string[] {
  const ns = doc.harness.namespace ?? '';
  const e = entityOf(doc, kind, name);
  if (!e) return [];
  const want =
    kind === 'agent'
      ? [`.claude/agents/${ns}${name}.md`]
      : kind === 'skill'
        ? [`.claude/skills/${ns}${name}/SKILL.md`]
        : kind === 'script'
          ? [scriptTarget(e as Parameters<typeof scriptTarget>[0])]
          : kind === 'artifact' && 'template' in e && e.template
            ? [`.flowbench/artifacts/${name}.md`]
            : kind === 'plugin'
              ? ['.mcp.json']
              : [];
  const tree = compileDoc(doc).tree;
  if (!tree) return [];
  return want.filter((p) => tree.files.some((f) => f.target === p));
}

/* ───────── Used in ───────── */

/** Columns for a workflow's blocks: longest path from its starts over waking connections (loops
 *  are "go back", not the flow). */
export function layersOf(doc: WorkflowFile, wf: Slug): Step[][] {
  const w = wfOf(doc, wf);
  if (!w) return [];
  const depth = new Map<Slug, number>(w.steps.map((s) => [s.id, 0]));
  const edges = w.connections.filter((c) => c.kind !== 'loop' && c.from.step !== c.to.step);
  for (let pass = 0; pass < w.steps.length; pass++) {
    let moved = false;
    for (const c of edges) {
      const d = (depth.get(c.from.step) ?? 0) + 1;
      if (d > (depth.get(c.to.step) ?? 0) && d < w.steps.length) {
        depth.set(c.to.step, d);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const cols: Step[][] = [];
  for (const s of w.steps) (cols[depth.get(s.id) ?? 0] ??= []).push(s);
  return cols.filter(Boolean);
}

/** Add an unused agent or script to a workflow as a block, then show it on the canvas. */
function AddToWorkflow({ kind, name }: { kind: 'agent' | 'script'; name: Slug }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const workflows = useEditor((s) => s.doc.workflows);
  const stepKind = kind === 'agent' ? 'agent' : 'script';
  const add = (wfId: Slug) =>
    editThen(() => {
      const st = editor().getState();
      let id = '';
      st.edit((d) => {
        const wf = wfOf(d, wfId);
        const ps = Object.values(wf?.layout?.positions ?? {});
        const right = ps.reduce<{ x: number; y: number } | undefined>((m, p) => (!m || p.x > m.x ? p : m), undefined);
        id = addStep(d, wfId, stepKind, { ...(kind === 'agent' ? { agent: name } : { script: name }), ...(right ? { position: { x: right.x + 240, y: right.y } } : {}) });
      });
      st.goToStep(wfId, id);
      location.hash = href({ screen: 'workflow', workflow: wfId });
    });
  return (
    <div className="x-addto">
      <Button ref={btn} small onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        <Icon name="add" size={14} /> Add to a workflow <Icon name="menu" size={14} />
      </Button>
      {open ? (
        <Popover as="ul" anchor={btn} onDismiss={() => setOpen(false)} className="x-menu" role="menu">
          {workflows.map((w) => (
            <li key={w.id} role="none">
              <button type="button" role="menuitem" onClick={() => add(w.id)}>
                <TypeIcon kind={{ entity: 'workflow' }} size={14} />
                {w.name}
                <span className="x-via">as {STEP[stepKind].word.toLowerCase()}</span>
              </button>
            </li>
          ))}
        </Popover>
      ) : null}
    </div>
  );
}

const stepsOnce = (us: Usage[]) => us.filter((u, i, xs) => xs.findIndex((x) => x.workflow === u.workflow && x.step === u.step) === i);

/** "Used in": the blocks that use it, grouped by workflow, each with its relation word; the
 *  Library entries that point at it; the file it becomes. The page's one home for these. */
export function UsedIn({ doc, kind, name }: { doc: WorkflowFile; kind: EntityKind; name: Slug }) {
  const uses = usagesOf(doc, kind, name);
  const by = referencedBy(doc, kind, name);
  const files = becomesOf(doc, kind, name);
  const wfs = [...new Map(uses.map((u) => [u.workflow, u.workflowName])).entries()];
  return (
    <aside className="fb-used" aria-labelledby="h-used">
      <h2 id="h-used">Used in</h2>
      {wfs.map(([wf, wfName]) => (
        <div key={wf} className="x-grp">
          <a className="x-gl" href={href({ screen: 'workflow', workflow: wf })}>
            {wfName}
          </a>
          <ul>
            {stepsOnce(uses.filter((u) => u.workflow === wf)).map((u) => (
              <li key={u.step}>
                <StepChip step={{ id: u.step, name: u.stepName, kind: u.kind }} workflow={u.workflow} />
                <span className="x-via">{u.via}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {by.length ? (
        <div className="x-grp">
          <span className="x-gl">Library</span>
          <ul>
            {by.map((r) => (
              <li key={`${r.kind}:${r.name}:${r.via}`}>
                <Chip kind={r.kind} name={r.name} />
                <span className="x-via">{r.via}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!uses.length && !by.length ? (
        <div className="x-none">
          <span>Nothing uses it yet.</span>
          {kind === 'agent' || kind === 'script' ? <AddToWorkflow kind={kind} name={name} /> : null}
        </div>
      ) : null}
      {files.length ? (
        <div className="x-grp">
          <span className="x-gl">Becomes</span>
          {files.map((f) => (
            <a key={f} className="x-file" href={`${href({ screen: 'compile' })}/${f.split('/').map(encodeURIComponent).join('/')}`}>
              {f}
            </a>
          ))}
        </div>
      ) : null}
    </aside>
  );
}
