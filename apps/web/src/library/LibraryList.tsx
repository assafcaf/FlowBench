/** Library list (docs/03 §3.1): tabs per entity type, search, rows with type tile, name,
 *  one-line description and "used in n blocks". `+ New` is the one primary. */
import type { WorkflowFile } from '@flowbench/schema';
import { useMemo } from 'react';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityBlurb, newEntity, usagesOf } from '../store/ops';
import { entityHref, href } from '../store/route';
import { TypeTile } from '../ui/Chip';
import { Button } from '../ui/controls';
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

const LIB_HINT: Record<EntityKind, string> = {
  agent: 'Who does the work',
  skill: 'Know-how agents load',
  rule: 'Limits every agent keeps',
  artifact: 'What steps hand over',
  script: 'Code that runs or checks',
};

/** The Library's sections, in the page (not the header): type, what it is for, how many. */
export function LibraryNav({ tab }: { tab: EntityKind }) {
  const doc = useEditor((s) => s.doc);
  return (
    <nav className="fb-libnav" aria-label="Library sections">
      {LIB_TABS.map((k) => (
        <a key={k} href={href({ screen: 'library', tab: k })} className={k === tab ? 'is-on' : ''} aria-current={k === tab ? 'page' : undefined}>
          <TypeTile kind={k} />
          <span className="x-t">
            <span className="x-name">{ENTITY[k].plural}</span>
            <span className="x-hint">{LIB_HINT[k]}</span>
          </span>
          <span className="x-n">{doc.library[COLLECTION[k]].length}</span>
        </a>
      ))}
    </nav>
  );
}

export function newInLibrary(kind: EntityKind): void {
  let name = '';
  editor()
    .getState()
    .edit((d) => {
      name = newEntity(d, kind);
    });
  location.hash = entityHref(kind, name, true);
}

export function LibraryList({ tab }: { tab: EntityKind }) {
  const doc = useEditor((s) => s.doc);
  const q = useEditor((s) => s.ui.librarySearch);
  const rows = useMemo(() => libraryRows(doc, tab, q), [doc, tab, q]);
  const m = ENTITY[tab];
  const editing = useEditor((s) => !!s.draft);
  return (
    <div className="fb-page fb-lib">
      <LibraryNav tab={tab} />
      <div className="x-list">
        <div className="x-bar">
        <input className="fb-input x-search" type="search" placeholder={`Search ${m.plural.toLowerCase()}`} value={q} onChange={(e) => editor().getState().setUi({ librarySearch: e.target.value })} aria-label={`Search ${m.plural}`} />
        <Button kind="primary" disabled={!editing} title={editing ? undefined : 'Press ✎ Edit at the top first'} onClick={() => newInLibrary(tab)}>
          + New {m.word.toLowerCase()}
        </Button>
      </div>
      {rows.length ? (
        <ul className="fb-rows">
          {rows.map((r) => (
            <li key={r.name}>
              <a href={entityHref(tab, r.name)} className="x-row">
                <TypeTile kind={tab} />
                <span className="x-main">
                  <span className="x-name">{r.name}</span>
                  <span className="x-blurb">{r.blurb || <em>No description yet</em>}</span>
                </span>
                <span className={`x-used${r.used ? '' : ' is-zero'}`}>{r.used ? `used in ${r.used} block${r.used > 1 ? 's' : ''}` : 'not used'}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div className="fb-empty">{q ? `No ${m.word.toLowerCase()} matches "${q}".` : `No ${m.plural.toLowerCase()} yet. Add one with + New.`}</div>
      )}
      </div>
    </div>
  );
}
