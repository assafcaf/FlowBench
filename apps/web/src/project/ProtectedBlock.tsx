/**
 * ADR-0066: the parts of the project agents may not change. A person picks them from the
 * project's own Library, workflows, steps and parameters (never typed). Like the project name, the
 * list is its own change, not part of the draft, so it is a control whether the draft is open or
 * not. A part the draft no longer holds, or holds differently from the version it started from, is
 * marked: protecting keeps what the draft holds now.
 */
import { useState } from 'react';
import { protectedAbsent, protectedTouched, type ProtectedPart, type WorkflowDocument } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { useEditor } from '../store/editor';
import { protectParts, useProtected } from '../store/projects';
import { Icon } from '../ui/Icon';

/** How the settings name a Library collection's entity. Any other collection is named by its key. */
const ENTITY: Record<string, string> = { agents: 'Agent', skills: 'Skill', rules: 'Rule', artifacts: 'Artifact type', scripts: 'Script', plugins: 'Plugin' };

const keyOf = (p: ProtectedPart): string => JSON.stringify(p);
const asDoc = (d: WorkflowFile): WorkflowDocument => d as unknown as WorkflowDocument;

/** Every part the document holds that a person may protect, with its words, grouped as the picker shows them. */
export function partsOf(doc: WorkflowFile): Array<{ group: string; items: Array<{ part: ProtectedPart; words: string }> }> {
  const out: Array<{ group: string; items: Array<{ part: ProtectedPart; words: string }> }> = [];
  const library = doc.library as unknown as Record<string, unknown>;
  for (const [collection, v] of Object.entries(library)) {
    if (!Array.isArray(v)) continue;
    const items = v.flatMap((e: unknown) => {
      const name = (e as { name?: unknown } | null)?.name;
      return typeof name === 'string' ? [{ part: { kind: 'entity', collection, name } as ProtectedPart, words: `${ENTITY[collection] ?? collection} ${name}` }] : [];
    });
    if (items.length) out.push({ group: ENTITY[collection] ? `${ENTITY[collection]}s` : collection, items });
  }
  if (doc.workflows.length) out.push({ group: 'Workflows', items: doc.workflows.map((w) => ({ part: { kind: 'workflow', workflow: w.id }, words: `Workflow ${w.name}` })) });
  for (const w of doc.workflows) {
    if (w.steps.length) out.push({ group: `Steps of ${w.name}`, items: w.steps.map((s) => ({ part: { kind: 'step', workflow: w.id, step: s.id }, words: `Step ${s.name} in ${w.name}` })) });
  }
  if (doc.params?.length) out.push({ group: 'Parameters', items: doc.params.map((p) => ({ part: { kind: 'param', name: p.name }, words: `Parameter ${p.name}` })) });
  return out;
}

/** A part in the settings' words, also when the draft no longer holds it. */
function wordsOf(p: ProtectedPart, known: Map<string, string>): string {
  const w = known.get(keyOf(p));
  if (w !== undefined) return w;
  switch (p.kind) {
    case 'entity':
      return `${ENTITY[p.collection] ?? p.collection} ${p.name}`;
    case 'workflow':
      return `Workflow ${p.workflow}`;
    case 'step':
      return `Step ${p.step} in ${p.workflow}`;
    case 'param':
      return `Parameter ${p.name}`;
  }
}

export function ProtectedBlock({ doc }: { doc: WorkflowFile }) {
  const parts = useProtected();
  const base = useEditor((s) => s.draft?.base);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const groups = partsOf(doc);
  const known = new Map(groups.flatMap((g) => g.items.map((i) => [keyOf(i.part), i.words] as const)));
  const held = new Set(parts.map(keyOf));
  const gone = new Set(protectedAbsent(parts, asDoc(doc)).map(keyOf));
  const changed = new Set(base ? protectedTouched(parts, asDoc(base), asDoc(doc)).map(keyOf) : []);
  const set = async (next: ProtectedPart[]) => {
    setBusy(true);
    const r = await protectParts(next);
    setBusy(false);
    setError('refused' in r ? r.refused : null);
  };
  const add = (key: string) => {
    const pick = groups.flatMap((g) => g.items).find((i) => keyOf(i.part) === key);
    if (pick) void set([...parts, pick.part]);
  };
  return (
    <section className="x-sec x-protect" aria-label="Protected from agents">
      <dl className="x-grid">
        <dt>Protected</dt>
        <dd className="x-wide">
          <span className="x-h">Agents, the assistant included, cannot change these parts or what points at them. You still can. Protecting a part keeps it as the draft holds it now.</span>
          {parts.length ? (
            <ul className="x-parts" aria-label="Protected parts">
              {parts.map((p) => (
                <li key={keyOf(p)}>
                  <Icon name="lock" size={14} />
                  <span>{wordsOf(p, known)}</span>
                  {gone.has(keyOf(p)) ? <span className="x-h">not in the draft</span> : changed.has(keyOf(p)) ? <span className="x-h">changed in this draft</span> : null}
                  <button type="button" className="fb-x" disabled={busy} aria-label={`Stop protecting ${wordsOf(p, known)}`} onClick={() => void set(parts.filter((x) => keyOf(x) !== keyOf(p)))}>
                    <Icon name="close" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <select className="fb-input x-addpart" value="" disabled={busy} onChange={(e) => add(e.target.value)} aria-label="Protect a part">
            <option value="">Protect a part…</option>
            {groups.map((g) => {
              const free = g.items.filter((i) => !held.has(keyOf(i.part)));
              return free.length ? (
                <optgroup key={g.group} label={g.group}>
                  {free.map((i) => (
                    <option key={keyOf(i.part)} value={keyOf(i.part)}>
                      {i.words}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </select>
          {error ? (
            <span className="x-h" role="alert">
              {error}
            </span>
          ) : null}
        </dd>
      </dl>
    </section>
  );
}
