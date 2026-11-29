/**
 * How a Library entity relates to the rest of the project, drawn rather than listed:
 * - Used in: each use is a mini-graph of its workflow (the blocks before, the block that uses it
 *   highlighted, the blocks after) plus what that block adds on top of the definition
 *   (definition vs use; Figma main component vs instance).
 * - The relations rail: a small vertical graph, who uses it → it → what it uses → the files it
 *   becomes (Backstage relations card, IA F8).
 */
import type { AgentStep, Diagnostic, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { compileDoc } from '../preview/compile';
import { editor, useEditor } from '../store/editor';
import { addStep, entityOf, usagesOf, wfOf, type Usage } from '../store/ops';
import { href } from '../store/route';
import { Chip, StepChip, Tag } from '../ui/Chip';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP, type EntityKind } from '../ui/types';
import { scriptTarget } from './content';

export type Ref = { kind: EntityKind; name: Slug; via: string };

/** Library entities that point at this one (agents with a skill, rules checked by a script…). */
export function referencedBy(doc: WorkflowFile, kind: EntityKind, name: Slug): Ref[] {
  const L = doc.library;
  const out: Ref[] = [];
  if (kind === 'skill') for (const a of L.agents) if (a.skills?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'preloads it' });
  if (kind === 'rule') for (const a of L.agents) if (a.rules?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'follows it' });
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

/** A workflow drawn small: its blocks in columns, wires measured from the laid-out nodes, the
 *  blocks that use the entity highlighted. */
function MiniGraph({ doc, wf, here }: { doc: WorkflowFile; wf: Slug; here: Set<Slug> }) {
  const cols = layersOf(doc, wf);
  const w = wfOf(doc, wf);
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<Array<{ d: string; on: boolean }>>([]);
  const key = JSON.stringify(w?.connections) + [...here].join();
  // Focus + context: the using blocks and their neighbours carry names; the rest of the workflow
  // shrinks to its kind icon (name in the tooltip), so a long workflow still fits.
  const near = new Set(here);
  for (const c of w?.connections ?? []) if (c.kind !== 'loop' && (here.has(c.from.step) || here.has(c.to.step))) near.add(c.from.step).add(c.to.step);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !w) return;
    const draw = () => {
      const o = el.getBoundingClientRect();
      const at = (id: Slug) => el.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const seen = new Set<string>();
      const out: Array<{ d: string; on: boolean }> = [];
      for (const c of w.connections) {
        const k = `${c.from.step}>${c.to.step}`;
        if (c.kind === 'loop' || c.from.step === c.to.step || seen.has(k)) continue;
        seen.add(k);
        const a = at(c.from.step);
        const b = at(c.to.step);
        if (!a || !b) continue;
        const x1 = a.right - o.left + el.scrollLeft;
        const y1 = a.top + a.height / 2 - o.top;
        const x2 = b.left - o.left + el.scrollLeft;
        const y2 = b.top + b.height / 2 - o.top;
        const m = (x1 + x2) / 2;
        out.push({ d: x2 > x1 ? `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}` : `M${x1},${y1} L${x2},${y2}`, on: here.has(c.from.step) || here.has(c.to.step) });
      }
      setPaths(out);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [key]);
  return (
    <div className="fb-snip" ref={box} role="group" aria-label={`${w?.name ?? wf}, with the blocks that use it highlighted`}>
      <svg className="x-wires" aria-hidden>
        <defs>
          <marker id={`fb-ah-${wf}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" className="x-ah" />
          </marker>
        </defs>
        {paths.map((p, i) => (
          <path key={i} d={p.d} className={p.on ? 'is-on' : undefined} markerEnd={`url(#fb-ah-${wf})`} />
        ))}
      </svg>
      {cols.map((col, i) => (
        <span key={i} className="x-col">
          {col.map((st) => (
            <SnipNode key={st.id} s={st} wf={wf} here={here.has(st.id)} compact={!near.has(st.id)} />
          ))}
        </span>
      ))}
    </div>
  );
}

/** One block on the snippet: kind icon + name; clicking selects it on the canvas. */
function SnipNode({ s, wf, here, compact }: { s: Step; wf: Slug; here?: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      data-node={s.id}
      className={`fb-snode${here ? ' is-here' : ''}${compact ? ' is-compact' : ''}`}
      title={`${STEP[s.kind].word} "${s.name}" · show on the canvas`}
      aria-current={here ? 'true' : undefined}
      onClick={() => editor().getState().goToStep(wf, s.id)}
    >
      <TypeIcon kind={{ step: s.kind }} size={here ? 14 : 12} />
      {compact ? <span className="sr">{s.name}</span> : s.name}
    </button>
  );
}

/** What one block adds on top of the agent definition it runs. */
function agentAdds(a: AgentStep): ReactNode[] {
  return [
    ...(a.skills ?? []).map((n) => <Chip key={`s:${n}`} kind="skill" name={n} added />),
    ...(a.rules ?? []).map((n) => <Chip key={`r:${n}`} kind="rule" name={n} added />),
    a.limits?.maxTurns ? <Tag key="mt">max {a.limits.maxTurns} turns</Tag> : null,
    a.doneWhen?.length ? <Tag key="dw">{a.doneWhen.length} done-when</Tag> : null,
    a.canAskHuman ? <Tag key="ask">can ask you</Tag> : null,
    a.peers?.length ? <Tag key="peers">talks to {a.peers.length}</Tag> : null,
  ].filter(Boolean);
}

/** Per using block: how it uses the entity (definition vs use). */
function UseRows({ doc, uses, kind }: { doc: WorkflowFile; uses: Usage[]; kind: EntityKind }) {
  const vias = [...new Set(uses.map((u) => u.via))];
  if (kind !== 'agent' && vias.length === 1)
    return (
      <div className="x-adds">
        <span className="x-k">{uses.length > 1 ? (uses.length === 2 ? 'Both blocks' : `All ${uses.length} blocks`) : uses[0]!.stepName}</span>
        <span>{vias[0]}</span>
      </div>
    );
  return (
    <ul className="x-addlist">
      {uses.map((u) => {
        const step = wfOf(doc, u.workflow)?.steps.find((s) => s.id === u.step);
        const extras = kind === 'agent' && step?.kind === 'agent' ? agentAdds(step) : null;
        const task = kind === 'agent' && step?.kind === 'agent' ? step.task.trim().split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') : undefined;
        return (
          <li key={`${u.step}/${u.via}`} className="x-adds">
            <span className="x-k">{u.stepName}</span>
            {kind === 'agent' ? (
              <>
                <span className="x-via">adds</span>
                {extras?.length ? extras : <span className="x-same">nothing: it runs the agent as written</span>}
                {task ? (
                  <span className="x-task" title={task}>
                    {task}
                  </span>
                ) : null}
              </>
            ) : (
              <span>{u.via}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Add an unused agent or script to a workflow as a block, then show it on the canvas. */
function AddToWorkflow({ kind, name }: { kind: 'agent' | 'script'; name: Slug }) {
  const [open, setOpen] = useState(false);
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
      <Button small onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon name="add" size={12} /> Add to a workflow <Icon name="menu" size={12} />
      </Button>
      {open ? (
        <ul className="x-menu" role="menu">
          {workflows.map((w) => (
            <li key={w.id} role="none">
              <button type="button" role="menuitem" onClick={() => add(w.id)}>
                <TypeIcon kind={{ entity: 'workflow' }} size={14} />
                {w.name}
                <span className="x-via">as {STEP[stepKind].word.toLowerCase()}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** One card per workflow that uses it: the workflow drawn small with the using blocks highlighted,
 *  then what each of those blocks does with it. */
export function UsedIn({ doc, kind, name }: { doc: WorkflowFile; kind: EntityKind; name: Slug }) {
  const uses = usagesOf(doc, kind, name);
  const byWf = [...new Map(uses.map((u) => [u.workflow, u.workflowName])).entries()];
  const blocks = new Set(uses.map((u) => `${u.workflow}/${u.step}`)).size;
  return (
    <section className="fb-esec" id="used-in" aria-label="Used in">
      <div className="x-sh">
        <h2>Used in</h2>
        {uses.length ? (
          <span className="x-n">
            {blocks} block{blocks > 1 ? 's' : ''} in {byWf.length} workflow{byWf.length > 1 ? 's' : ''}
          </span>
        ) : null}
      </div>
      {uses.length ? (
        <div className="fb-uselist">
          {byWf.map(([wf, wfName]) => {
            const here = uses.filter((u) => u.workflow === wf);
            return (
              <article key={wf} className="fb-use">
                <header className="x-uh">
                  <a href={href({ screen: 'workflow', workflow: wf })}>
                    <TypeIcon kind={{ entity: 'workflow' }} size={14} />
                    {wfName}
                  </a>
                  <span className="x-via">
                    {new Set(here.map((u) => u.step)).size} of {wfOf(doc, wf)?.steps.length ?? 0} blocks
                  </span>
                </header>
                <MiniGraph doc={doc} wf={wf} here={new Set(here.map((u) => u.step))} />
                <UseRows doc={doc} uses={here} kind={kind} />
              </article>
            );
          })}
        </div>
      ) : (
        <div className="fb-usenone">
          <Icon name="uses" />
          <span>No block uses it yet{kind === 'agent' || kind === 'script' ? '' : '; the compiled harness leaves it out'}.</span>
          {kind === 'agent' || kind === 'script' ? <AddToWorkflow kind={kind} name={name} /> : null}
        </div>
      )}
    </section>
  );
}

/* ───────── the relations rail ───────── */

function Tier({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="x-tier">
      <span className="x-tl">{label}</span>
      {children}
    </div>
  );
}

const stepsOnce = (us: Usage[]) => us.filter((u, i, xs) => xs.findIndex((x) => x.workflow === u.workflow && x.step === u.step) === i);

/** Step chips, one line per workflow. */
function StepList({ uses }: { uses: Usage[] }) {
  return (
    <>
      {stepsOnce(uses).map((u) => (
        <div key={`${u.workflow}/${u.step}`} className="x-item">
          <StepChip step={{ id: u.step, name: u.stepName, kind: u.kind }} workflow={u.workflow} />
          <span className="x-via">in {u.workflowName}</span>
        </div>
      ))}
    </>
  );
}

/** Who uses it → it → what it uses → the files it becomes. An artifact type reads as a flow:
 *  the blocks that write it → it → the blocks that read it. `skipUses` when the page already
 *  draws what it is made of (the agent's composition card). */
export function RelationRail({ doc, kind, name, skipUses }: { doc: WorkflowFile; kind: EntityKind; name: Slug; skipUses?: boolean }) {
  const uses = usagesOf(doc, kind, name);
  const by = referencedBy(doc, kind, name);
  const out = skipUses ? [] : referencesOf(doc, kind, name);
  const files = becomesOf(doc, kind, name);
  const wfs = [...new Map(uses.map((u) => [u.workflow, u.workflowName])).entries()];
  const writers = kind === 'artifact' ? uses.filter((u) => u.via.startsWith('writes')) : [];
  const readers = kind === 'artifact' ? uses.filter((u) => !u.via.startsWith('writes')) : [];
  const above =
    kind === 'artifact' ? (
      writers.length ? (
        <Tier label="Written by">
          <StepList uses={writers} />
        </Tier>
      ) : null
    ) : wfs.length || by.length ? (
      <Tier label="Used by">
        {wfs.map(([wf, wfName]) => {
          const n = stepsOnce(uses.filter((u) => u.workflow === wf)).length;
          return (
            <div key={wf} className="x-item">
              <Chip kind="workflow" id={wf} name={wfName} />
              <span className="x-via">
                {n} block{n > 1 ? 's' : ''}
              </span>
            </div>
          );
        })}
        {by.map((r) => (
          <div key={`${r.kind}:${r.name}`} className="x-item">
            <Chip kind={r.kind} name={r.name} />
            <span className="x-via">{r.via}</span>
          </div>
        ))}
      </Tier>
    ) : null;
  const below: ReactNode[] = [];
  if (readers.length)
    below.push(
      <Tier key="read" label="Read by">
        <StepList uses={readers} />
      </Tier>,
    );
  if (out.length)
    below.push(
      <Tier key="uses" label="Uses">
        {out.map((r) => (
          <div key={`${r.kind}:${r.name}:${r.via}`} className="x-item">
            <Chip kind={r.kind} name={r.name} />
            <span className="x-via">{r.via}</span>
          </div>
        ))}
      </Tier>,
    );
  if (files.length)
    below.push(
      <Tier key="files" label="Becomes">
        {files.map((f) => (
          <a key={f} className="x-file" href={href({ screen: 'compile' })} title="Open it in the compiled harness">
            {f}
          </a>
        ))}
      </Tier>,
    );
  return (
    <aside className="fb-rel" aria-label="Relations">
      <h2>Relations</h2>
      {above ?? <span className="x-empty">{kind === 'artifact' ? 'No block writes it.' : 'Nothing uses it yet.'}</span>}
      <span className="x-link" aria-hidden />
      <span className="x-me">
        <TypeIcon kind={{ entity: kind }} />
        <span>{name}</span>
      </span>
      {below.map((t) => (
        <div key={(t as { key: string }).key} className="x-below">
          <span className="x-link" aria-hidden />
          {t}
        </div>
      ))}
    </aside>
  );
}
