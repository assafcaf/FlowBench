/** Library list (docs/03 §3.1): one page head with the one primary (+ New …), Tabs per entity
 *  type, search, and rows with type tile, name, one-line description and how often it is used. */
import type { WorkflowFile } from '@flowbench/schema';
import { useMemo, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityBlurb, newEntity, renameEntity, slugify, uniqueName, usagesOf } from '../store/ops';
import { entityHref, href } from '../store/route';
import { TypeTile } from '../ui/Chip';
import { Button, EmptyState, TabPanel, Tabs } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { PageHeader } from '../ui/PageHeader';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';

export const LIB_TABS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script'];

export interface LibRow {
  name: string;
  blurb: string;
  used: number;
  workflows: number;
}

/** Rows of one Library tab, filtered by `q` (name or description). */
export function libraryRows(doc: WorkflowFile, kind: EntityKind, q = ''): LibRow[] {
  const t = q.trim().toLowerCase();
  return entitiesOf(doc, kind)
    .filter((e) => !t || e.name.includes(t) || entityBlurb(e).toLowerCase().includes(t))
    .map((e) => {
      const u = usagesOf(doc, kind, e.name);
      return { name: e.name, blurb: entityBlurb(e), used: u.length, workflows: new Set(u.map((x) => x.workflow)).size };
    });
}

export const LIB_HINT: Record<EntityKind, string> = {
  agent: 'Who does the work',
  skill: 'Know-how agents load',
  rule: 'Limits every agent keeps',
  artifact: 'What steps hand over',
  script: 'Code that runs or checks',
};

/** The Library's sections as real tabs (type glyph in its hue, count). */
export function LibraryNav({ tab }: { tab: EntityKind }) {
  const doc = useEditor((s) => s.doc);
  return (
    <Tabs
      id="lib"
      label="Library sections"
      value={tab}
      onChange={(k) => (location.hash = href({ screen: 'library', tab: k }))}
      items={LIB_TABS.map((k) => ({ value: k, label: ENTITY[k].plural, glyph: ENTITY[k].glyph, glyphColor: ENTITY[k].hue, count: doc.library[COLLECTION[k]].length, title: LIB_HINT[k] }))}
    />
  );
}

/** Creates an entity named `wanted` (cleaned up, unique) in the draft and opens its page. */
export function newInLibrary(kind: EntityKind, wanted?: string): void {
  editThen(() => {
    const st = editor().getState();
    let name = '';
    st.edit((d) => {
      name = newEntity(d, kind);
      if (wanted?.trim()) {
        const to = uniqueName(slugify(wanted, kind), entitiesOf(d, kind).map((e) => e.name).filter((n) => n !== name));
        renameEntity(d, kind, name, to);
        name = to;
      }
    });
    location.hash = entityHref(kind, name);
  });
}

/** "+ New …": asks for a name first, so no placeholder entity is created (product F8). */
function NewEntity({ kind }: { kind: EntityKind }) {
  const [asking, setAsking] = useState(false);
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const word = ENTITY[kind].word.toLowerCase();
  if (!asking)
    return (
      <Button
        kind="primary"
        onClick={() => {
          setAsking(true);
          requestAnimationFrame(() => ref.current?.focus());
        }}
      >
        <span aria-hidden>{ICON.add}</span> New {word}
      </Button>
    );
  const done = () => {
    newInLibrary(kind, v || undefined);
    setAsking(false);
    setV('');
  };
  return (
    <form
      className="fb-chiprow"
      onSubmit={(e) => {
        e.preventDefault();
        done();
      }}
    >
      <input ref={ref} className="fb-input is-mono" style={{ width: 220 }} value={v} placeholder={`${word} name`} aria-label={`Name of the new ${word}`} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAsking(false)} />
      <Button kind="primary" type="submit">
        Create
      </Button>
      <Button kind="quiet" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </form>
  );
}

const usedWords = (r: LibRow) => (r.used ? `${r.used} block${r.used > 1 ? 's' : ''}${r.workflows > 1 ? ` · ${r.workflows} workflows` : ''}` : 'not used');

export function LibraryList({ tab }: { tab: EntityKind }) {
  const doc = useEditor((s) => s.doc);
  const q = useEditor((s) => s.ui.librarySearch);
  const rows = useMemo(() => libraryRows(doc, tab, q), [doc, tab, q]);
  const m = ENTITY[tab];
  const total = doc.library[COLLECTION[tab]].length;
  return (
    <div className="fb-page fb-library">
      <PageHeader compact meta="The project's reusable definitions. Workflows use them; editing one changes every block that does." actions={<NewEntity key={tab} kind={tab} />} />
      <LibraryNav tab={tab} />
      <TabPanel id="lib" value={tab}>
        <div className="x-bar">
          <span className="x-hint">{LIB_HINT[tab]}</span>
          {total > 4 || q ? <input className="fb-input x-search" type="search" placeholder={`Search ${m.plural.toLowerCase()}`} value={q} onChange={(e) => editor().getState().setUi({ librarySearch: e.target.value })} aria-label={`Search ${m.plural}`} style={{ marginLeft: 'auto' }} /> : null}
        </div>
        {rows.length ? (
          <ul className="fb-rows">
            {rows.map((r) => (
              <li key={r.name}>
                <a href={entityHref(tab, r.name)} className="x-row">
                  <TypeTile kind={tab} />
                  <span className="x-main">
                    <span className="x-name">{r.name}</span>
                    <span className="x-blurb">{r.blurb || <span className="x-none">No description yet</span>}</span>
                  </span>
                  <span className={`x-n${r.used ? '' : ' is-zero'}`}>
                    {r.used ? <span aria-hidden>{ICON.uses}</span> : null}
                    {usedWords(r)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : q ? (
          <EmptyState glyph={ICON.search}>No {m.word.toLowerCase()} matches "{q}".</EmptyState>
        ) : (
          <EmptyState glyph={m.glyph} glyphColor={m.hue} action={<Button onClick={() => newInLibrary(tab)}>New {m.word.toLowerCase()}</Button>}>
            No {m.plural.toLowerCase()} yet.
          </EmptyState>
        )}
      </TabPanel>
    </div>
  );
}
