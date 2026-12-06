/** Library list (round 3): the page head (title, the one primary New …), type tabs with counts and
 *  a search on one line, then a grid of quiet cards: the type glyph inline with the name, one line,
 *  what it is at a glance as plain secondary text, and where it is used. No helper copy: the tab
 *  says what the type is. Patterns: Linear / Vercel lists, Backstage catalog. */
import type { AgentDef, ArtifactType, Diagnostic, PluginDef, RuleDef, ScriptDef, SkillDef, WorkflowFile } from '@flowbench/schema';
import { useMemo, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityBlurb, entityOf, newEntity, renameEntity, slugify, uniqueName, usagesOf } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Badge } from '../ui/Chip';
import { Button, EmptyState, TabPanel, Tabs } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { PageHead } from '../ui/PageHead';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { PluginGallery, pluginFacts } from './plugins';
import { problemsOf, referencedBy } from './Relations';
import { FromLibrary } from './Shared';
import { DEFAULT_MODEL } from './content';
import './library.css';

export const LIB_TABS: EntityKind[] = ['agent', 'skill', 'plugin', 'rule', 'artifact', 'script'];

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

/** What each type is for: the tab's tooltip only. */
export const LIB_HINT: Record<EntityKind, string> = {
  agent: 'Who does the work',
  skill: 'Know-how agents load',
  rule: 'Limits every agent keeps',
  artifact: 'What steps hand over',
  script: 'Code that runs or checks',
  plugin: 'Outside tools agents use (Jira, GitHub…)',
};

/** The Library's sections as real tabs (words and counts; Linear, Vercel, Primer). */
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
      items={LIB_TABS.map((k) => ({ value: k, label: ENTITY[k].plural, count: q.trim() ? libraryRows(doc, k, q).length : (doc.library[COLLECTION[k]]?.length ?? 0), title: LIB_HINT[k] }))}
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

const usedWords = (r: LibRow) => (r.used ? `used in ${r.used} block${r.used > 1 ? 's' : ''}` : r.refs ? `used by ${r.refs} in the Library` : 'unused');

/** What a card says about its entity at a glance (model, format, runtime…), as plain words. */
export function facts(doc: WorkflowFile, kind: EntityKind, name: string): string[] {
  const e = entityOf(doc, kind, name);
  if (!e) return [];
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  switch (kind) {
    case 'agent': {
      const a = e as AgentDef;
      return [a.model === undefined || a.model === 'inherit' ? DEFAULT_MODEL : a.model, a.skills?.length ? n(a.skills.length, 'skill') : '', a.rules?.length ? n(a.rules.length, 'rule') : ''].filter(Boolean);
    }
    case 'skill':
      return [{ auto: 'Agent only', manual: 'You only', both: 'Agent or you' }[(e as SkillDef).invocation ?? 'both']];
    case 'rule': {
      const r = e as RuleDef;
      return [r.appliesTo === '*' ? 'Every agent' : n(r.appliesTo.length, 'agent'), r.check ? `checked by ${r.check}` : ''].filter(Boolean);
    }
    case 'artifact': {
      const a = e as ArtifactType;
      return [a.format, a.template ? 'template' : ''].filter(Boolean);
    }
    case 'script':
      return [(e as ScriptDef).runtime];
    case 'plugin':
      return pluginFacts(e as PluginDef);
  }
}

/** One Library entity as a quiet card: glyph and name, one line, facts and where it is used. */
function LibCard({ doc, kind, r, problems }: { doc: WorkflowFile; kind: EntityKind; r: LibRow; problems: Diagnostic[] }) {
  const errors = problems.filter((d) => d.level === 'error').length;
  return (
    <a href={entityHref(kind, r.name)} className="fb-lcard">
      <span className="x-top">
        <TypeIcon kind={{ entity: kind }} size={16} />
        <span className="x-name">{r.name}</span>
        {problems.length ? (
          <Badge tone={errors ? 'failed' : 'needs'} title={problems.map((d) => d.message).join('\n')}>
            {errors ? `${errors} error${errors > 1 ? 's' : ''}` : `${problems.length} warning${problems.length > 1 ? 's' : ''}`}
          </Badge>
        ) : null}
      </span>
      {r.blurb ? <span className="x-blurb">{r.blurb}</span> : null}
      <span className="x-foot">
        {[...facts(doc, kind, r.name), usedWords(r)].join(' · ')}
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
  // Plugins are picked from a catalogue, not named from scratch (the gallery has "another server").
  const [gallery, setGallery] = useState(false);
  const plugins = tab === 'plugin';
  const showGallery = plugins && (gallery || (!rows.length && !q));
  // the shared Library across projects (docs/library-spec.md §6), opened on demand
  const [shared, setShared] = useState(false);
  return (
    <div className="fb-page fb-libidx">
      <PageHead
        actions={
          <>
            <Button kind="quiet" onClick={() => setShared(true)} disabled={shared}>
              <Icon name="library" size={14} /> From the Library
            </Button>
            {plugins ? (
              <Button kind="primary" onClick={() => setGallery(true)} disabled={showGallery}>
                <Icon name="add" size={14} /> Add plugin
              </Button>
            ) : (
              <NewEntity key={tab} kind={tab} />
            )}
          </>
        }
      />
      <div className="x-filter">
        <LibraryNav tab={tab} />
        {/* search earns its place only on a long list (round 4: under 8 cards you read them) */}
        {q || (doc.library[COLLECTION[tab]]?.length ?? 0) >= 8 ? (
          <label className="x-search">
            <Icon name="search" size={14} />
            <input className="fb-input" type="search" placeholder={`Search ${m.plural.toLowerCase()}`} value={q} onChange={(e) => editor().getState().setUi({ librarySearch: e.target.value })} aria-label={`Search ${m.plural.toLowerCase()}`} />
          </label>
        ) : null}
      </div>
      <TabPanel id="lib" value={tab}>
        {shared ? <FromLibrary key={tab} kind={tab} onClose={() => setShared(false)} /> : null}
        {showGallery ? <PluginGallery {...(rows.length ? { onClose: () => setGallery(false) } : {})} /> : null}
        {showGallery && !rows.length ? null : rows.length ? (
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
