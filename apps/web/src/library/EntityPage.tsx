/**
 * A Library entity (docs/03 §3.1): one page template for reading and editing (design-system F8).
 * The head, the sections and the rows stay where they are; Edit only turns each value into its
 * control. The rail answers both directions (IA F8): which workflows and blocks use it, what it
 * uses, and which Library entities point at it; an unused agent or script can be added to a
 * workflow from here (product F8).
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { addStep, entitiesOf, entityOf, renameEntity, slugify, uniqueName, usagesOf, wfOf, type AnyEntity } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Chip, StepChip, TypeTile } from '../ui/Chip';
import { Button, CommitInput, EmptyState, TextArea } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { ENTITY, STEP, type EntityKind } from '../ui/types';
import { DeleteEntity, EntityBody, editEntity } from './EntityForm';

type Ref = { kind: EntityKind; name: Slug; via: string };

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
        <span aria-hidden>{ICON.add}</span> Add to a workflow <span aria-hidden>{ICON.menu}</span>
      </Button>
      {open ? (
        <ul className="x-menu" role="menu">
          {workflows.map((w) => (
            <li key={w.id} role="none">
              <button type="button" role="menuitem" onClick={() => add(w.id)}>
                <span aria-hidden style={{ color: ENTITY.workflow.hue }}>
                  {ENTITY.workflow.glyph}
                </span>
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

function Relations({ doc, kind, name }: { doc: WorkflowFile; kind: EntityKind; name: Slug }) {
  const uses = usagesOf(doc, kind, name);
  const refs = referencedBy(doc, kind, name);
  const out = referencesOf(doc, kind, name);
  const byWf = [...new Set(uses.map((u) => u.workflow))];
  const w = ENTITY.workflow;
  return (
    <aside className="fb-rail" aria-label="Relations">
      <section id="used-in">
        <h3>Used in</h3>
        {uses.length ? (
          byWf.map((wf) => (
            <div key={wf} className="x-wf">
              <a className="x-wfname" href={href({ screen: 'workflow', workflow: wf })}>
                <span aria-hidden style={{ color: w.hue }}>
                  {w.glyph}
                </span>{' '}
                {uses.find((u) => u.workflow === wf)!.workflowName}
              </a>
              <ul>
                {uses
                  .filter((u) => u.workflow === wf)
                  .map((u) => (
                    <li key={u.step}>
                      <StepChip step={{ id: u.step, name: u.stepName, kind: u.kind }} workflow={wf} />
                      <span className="x-via">{u.via}</span>
                    </li>
                  ))}
              </ul>
            </div>
          ))
        ) : (
          <>
            <p className="x-empty">No block uses it yet.</p>
            {kind === 'agent' || kind === 'script' ? <AddToWorkflow kind={kind} name={name} /> : null}
          </>
        )}
      </section>
      {out.length ? (
        <section>
          <h3>Uses</h3>
          <ul>
            {out.map((r) => (
              <li key={`${r.kind}:${r.name}:${r.via}`}>
                <Chip kind={r.kind} name={r.name} />
                <span className="x-via">{r.via}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {refs.length ? (
        <section>
          <h3>Used by in the Library</h3>
          <ul>
            {refs.map((r) => (
              <li key={`${r.kind}:${r.name}`}>
                <Chip kind={r.kind} name={r.name} />
                <span className="x-via">{r.via}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </aside>
  );
}

/** The page head: tile, kind, name and description; while editing, the name and description are
 *  their inputs in the same place. */
function EntityHead({ kind, e, edit }: { kind: EntityKind; e: AnyEntity; edit: boolean }) {
  const m = ENTITY[kind];
  const name = e.name;
  const blurb = 'description' in e ? e.description : undefined;
  const rename = (v: string) => {
    const st = editor().getState();
    const to = uniqueName(slugify(v, kind), entitiesOf(st.doc, kind).map((x) => x.name).filter((n) => n !== name));
    if (to === name) return;
    st.edit((d) => renameEntity(d, kind, name, to));
    history.replaceState(null, '', entityHref(kind, to));
    st.navigate({ screen: 'entity', kind, name: to, edit: false });
  };
  return (
    <header className="fb-ehead">
      <TypeTile kind={kind} size={40} />
      <div className="x-t">
        <div className="x-kind">
          <a href={href({ screen: 'library', tab: kind })}>{m.plural}</a> · Library
        </div>
        {edit ? (
          <h1>
            <span className="x-namein-wrap">
              <CommitInput mono value={name} onCommit={rename} ariaLabel="Name" />
            </span>
          </h1>
        ) : (
          <h1>{name}</h1>
        )}
        {blurb !== undefined ? (
          edit ? (
            <div className="x-desc">
              <TextArea rows={2} value={blurb} placeholder={kind === 'agent' ? 'What it does: Claude reads this to pick it' : 'One line on what it is for'} onChange={(v) => editEntity(kind, name, (x: AnyEntity) => ((x as { description: string }).description = v), 'desc')} />
            </div>
          ) : blurb ? (
            <p className="x-desc">{blurb}</p>
          ) : null
        ) : null}
      </div>
      {edit ? null : (
        <div className="x-acts">
          <Button onClick={() => editThen()} title={`Edit this ${m.word.toLowerCase()} in the draft`}>
            <span aria-hidden>{ICON.edit}</span> Edit
          </Button>
        </div>
      )}
    </header>
  );
}

export function EntityPage({ kind, name }: { kind: EntityKind; name: Slug; edit?: boolean }) {
  const doc = useEditor((s) => s.doc);
  // One draft for the whole project: while it is open, every entity page edits in place.
  const edit = useEditor((s) => !!s.draft);
  const e = entityOf(doc, kind, name);
  const m = ENTITY[kind];
  if (!e)
    return (
      <div className="fb-page">
        <EmptyState glyph={m.glyph} glyphColor={m.hue} action={<a className="fb-btn" href={href({ screen: 'library', tab: kind })}>Back to {m.plural.toLowerCase()}</a>}>
          There is no {m.word.toLowerCase()} called "{name}" in the Library.
        </EmptyState>
      </div>
    );
  return (
    <div className={`fb-page fb-entity${edit ? ' is-editing' : ''}`}>
      <div className="x-main">
        <EntityHead kind={kind} e={e} edit={edit} />
        <EntityBody kind={kind} e={e} edit={edit} />
        {edit ? <DeleteEntity kind={kind} name={e.name} /> : null}
      </div>
      <Relations doc={doc} kind={kind} name={e.name} />
    </div>
  );
}
