/** Library list (round 2): a visual index. One page head with the one primary (New …), type
 *  tabs with counts and a search on one line, then a grid of cards per type: icon, name, one line,
 *  what it is at a glance (model, format, runtime) and its state (used in n blocks, unused, has
 *  problems). Patterns: Vercel/Linear card grids, Backstage catalog. */
import type { AgentDef, ArtifactType, Diagnostic, RuleDef, ScriptDef, SkillDef, WorkflowFile } from '@flowbench/schema';
import { useMemo, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityBlurb, entityOf, newEntity, renameEntity, slugify, uniqueName, usagesOf } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Badge, Tag, TypeTile } from '../ui/Chip';
import { Button, EmptyState, TabPanel, Tabs } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { PageHeader } from '../ui/PageHeader';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { problemsOf, referencedBy } from './Relations';
import './library.css';

export const LIB_TABS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script'];

export interface LibRow {
  name: string;
  blurb: string;
  used: number;
  workflows: number;
  /** Library entities that point at it (an agent's skill, a rule's check script…). */
  refs: number;
}

/** Rows of one Library tab, filtered by `q` (name or description). */
export function libraryRows(doc: WorkflowFile, kind: EntityKind, q = ''): LibRow[] {
  const t = q.trim().toLowerCase();
  return entitiesOf(doc, kind)
    .filter((e) => !t || e.name.includes(t) || entityBlurb(e).toLowerCase().includes(t))
    .map((e) => {
      const u = usagesOf(doc, kind, e.name);
      return { name: e.name, blurb: entityBlurb(e), used: u.length, workflows: new Set(u.map((x) => x.workflow)).size, refs: referencedBy(doc, kind, e.name).length };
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
  // While searching, each tab counts its matches, so the type that has them shows.
  const q = useEditor((s) => s.ui.librarySearch);
  return (
    <Tabs
      id="lib"
      label="Library sections"
      value={tab}
      onChange={(k) => (location.hash = href({ screen: 'library', tab: k }))}
      items={LIB_TABS.map((k) => ({ value: k, label: ENTITY[k].plural, glyph: <TypeIcon kind={{ entity: k }} size={14} />, count: q.trim() ? libraryRows(doc, k, q).length : doc.library[COLLECTION[k]].length, title: LIB_HINT[k] }))}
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
        <Icon name="add" size={14} /> New {word}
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

const usedWords = (r: LibRow) => (r.used ? `${r.used} block${r.used > 1 ? 's' : ''}${r.workflows > 1 ? ` · ${r.workflows} workflows` : ''}` : r.refs ? `${r.refs} in the Library` : 'Unused');

/** What a card says about its entity at a glance (model, format, runtime…): plain tags. */
function Facts({ doc, kind, name }: { doc: WorkflowFile; kind: EntityKind; name: string }) {
  const e = entityOf(doc, kind, name);
  if (!e) return null;
  switch (kind) {
    case 'agent': {
      const a = e as AgentDef;
      return (
        <>
          <Tag mono>{a.model ?? 'inherit'}</Tag>
          {a.skills?.length ? (
            <span className="x-fact" title={`Skills: ${a.skills.join(', ')}`}>
              <TypeIcon kind={{ entity: 'skill' }} size={12} />
              {a.skills.length}
            </span>
          ) : null}
          {a.rules?.length ? (
            <span className="x-fact" title={`Rules: ${a.rules.join(', ')}`}>
              <TypeIcon kind={{ entity: 'rule' }} size={12} />
              {a.rules.length}
            </span>
          ) : null}
        </>
      );
    }
    case 'skill':
      return <Tag>{{ auto: 'Agent only', manual: 'You only', both: 'Agent or you' }[(e as SkillDef).invocation ?? 'both']}</Tag>;
    case 'rule': {
      const r = e as RuleDef;
      return (
        <>
          <Tag>{r.appliesTo === '*' ? 'Every agent' : `${r.appliesTo.length} agent${r.appliesTo.length === 1 ? '' : 's'}`}</Tag>
          {r.check ? (
            <span className="x-fact" title={`Checked by ${r.check}`}>
              <TypeIcon kind={{ entity: 'script' }} size={12} />
              {r.check}
            </span>
          ) : null}
        </>
      );
    }
    case 'artifact': {
      const a = e as ArtifactType;
      return (
        <>
          <Tag>{a.format}</Tag>
          {a.template ? <Tag>template</Tag> : null}
        </>
      );
    }
    case 'script':
      return <Tag mono>{(e as ScriptDef).runtime}</Tag>;
  }
}

/** One Library entity as a card: icon, name, one line, what it is at a glance, and its state. */
function LibCard({ doc, kind, r, problems }: { doc: WorkflowFile; kind: EntityKind; r: LibRow; problems: Diagnostic[] }) {
  const errors = problems.filter((d) => d.level === 'error').length;
  return (
    <a href={entityHref(kind, r.name)} className="fb-lcard">
      <span className="x-top">
        <TypeTile kind={kind} size={32} />
        <span className="x-name">{r.name}</span>
        {problems.length ? (
          <Badge tone={errors ? 'failed' : 'needs'} title={problems.map((d) => d.message).join('\n')}>
            {errors ? `${errors} error${errors > 1 ? 's' : ''}` : `${problems.length} warning${problems.length > 1 ? 's' : ''}`}
          </Badge>
        ) : null}
      </span>
      <span className="x-blurb">{r.blurb || <span className="x-none">No description yet</span>}</span>
      <span className="x-foot">
        <span className="x-facts">
          <Facts doc={doc} kind={kind} name={r.name} />
        </span>
        <span className={`x-used${r.used || r.refs ? '' : ' is-zero'}`} title={r.used ? undefined : r.refs ? 'No block uses it directly; other Library entities do' : 'No block or Library entity uses it'}>
          {r.used || r.refs ? <Icon name="uses" size={12} /> : null}
          {usedWords(r)}
        </span>
      </span>
    </a>
  );
}

export function LibraryList({ tab }: { tab: EntityKind }) {
  const doc = useEditor((s) => s.doc);
  const q = useEditor((s) => s.ui.librarySearch);
  const ds = useDiagnostics();
  const rows = useMemo(() => libraryRows(doc, tab, q), [doc, tab, q]);
  const m = ENTITY[tab];
  return (
    <div className="fb-page fb-libidx">
      <PageHeader compact meta="The project's reusable definitions. Workflows use them; editing one changes every block that does." actions={<NewEntity key={tab} kind={tab} />} />
      <div className="x-filter">
        <LibraryNav tab={tab} />
        <label className="x-search">
          <Icon name="search" size={14} />
          <input className="fb-input" type="search" placeholder={`Search ${m.plural.toLowerCase()}`} value={q} onChange={(e) => editor().getState().setUi({ librarySearch: e.target.value })} aria-label={`Search ${m.plural.toLowerCase()}`} />
        </label>
      </div>
      <TabPanel id="lib" value={tab}>
        <p className="x-hint">{LIB_HINT[tab]}</p>
        {rows.length ? (
          <ul className="x-grid">
            {rows.map((r) => (
              <li key={r.name}>
                <LibCard doc={doc} kind={tab} r={r} problems={problemsOf(ds, tab, r.name)} />
              </li>
            ))}
          </ul>
        ) : q ? (
          <EmptyState glyph={<Icon name="search" size={20} />}>No {m.word.toLowerCase()} matches "{q}".</EmptyState>
        ) : (
          <EmptyState glyph={<TypeIcon kind={{ entity: tab }} size={20} />} action={<Button onClick={() => newInLibrary(tab)}>New {m.word.toLowerCase()}</Button>}>
            No {m.plural.toLowerCase()} yet.
          </EmptyState>
        )}
      </TabPanel>
    </div>
  );
}
