/**
 * A Library entity page (round 3): the page head (type glyph inline with the name, the
 * description, a problem count when there is one), what it is as a definition list with its
 * content as a document (EntityBody), and one "Used in" side list. One layout for reading and
 * editing: while the draft is open, values turn into controls where they stand. The header owns
 * Edit; the page has no second one.
 * Patterns: Backstage entity page (relations on the side), Linear issue sidebar, Notion properties.
 */
import type { Slug } from '@flowbench/schema';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityOf, renameEntity, slugify, uniqueName, type AnyEntity } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Badge } from '../ui/Chip';
import { CommitInput, EmptyState } from '../ui/controls';
import { TypeIcon } from '../ui/Icon';
import { ENTITY, type EntityKind } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { DeleteEntity, EntityBody, editEntity } from './EntityForm';
import { problemsOf, UsedIn } from './Relations';
import { LibraryStanding } from './Shared';
import './library.css';

export { referencedBy, referencesOf } from './Relations';

/** The page head: glyph and name, description, problems; while editing, the name and the
 *  description are their inputs in the same place. */
function EntityHead({ kind, e, edit }: { kind: EntityKind; e: AnyEntity; edit: boolean }) {
  const name = e.name;
  const blurb = 'description' in e ? e.description : undefined;
  const problems = problemsOf(useDiagnostics(), kind, name);
  const errors = problems.filter((d) => d.level === 'error').length;
  const rename = (v: string) => {
    const st = editor().getState();
    const to = uniqueName(slugify(v, kind), entitiesOf(st.doc, kind).map((x) => x.name).filter((n) => n !== name));
    if (to === name) return;
    st.edit((d) => renameEntity(d, kind, name, to));
    history.replaceState(null, '', entityHref(kind, to));
    st.navigate({ screen: 'entity', kind, name: to, edit: false });
  };
  // The page's subject, not its title: the header's crumb is the one h1 (round 4), so the name is
  // an h2. Editing changes only the values, in place: the name and the line stay where they are.
  return (
    <header className="fb-phead fb-ent-head">
      <div className="x-t">
        <h2>
          <TypeIcon kind={{ entity: kind }} size={20} />
          {edit ? <CommitInput mono value={name} onCommit={rename} ariaLabel="Name" /> : name}
        </h2>
        {blurb === undefined ? null : edit ? (
          <div className="x-meta">
            <textarea className="fb-input fb-area" rows={1} aria-label="Description" value={blurb} placeholder={kind === 'agent' ? 'What it does: Claude reads this to pick it' : 'One line on what it is for'} onChange={(ev) => editEntity(kind, name, (x: AnyEntity) => ((x as { description: string }).description = ev.target.value), 'desc')} />
          </div>
        ) : blurb ? (
          <div className="x-meta">{blurb}</div>
        ) : null}
      </div>
      <div className="x-acts">
        {problems.length ? (
          <Badge tone={errors ? 'failed' : 'needs'} title={problems.map((d) => d.message).join('\n')}>
            {errors ? `${errors} error${errors > 1 ? 's' : ''}` : `${problems.length} warning${problems.length > 1 ? 's' : ''}`}
          </Badge>
        ) : (
          // a copy with problems is fixed here first; the Library keeps only valid entities (L4)
          <LibraryStanding kind={kind} e={e} />
        )}
      </div>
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
        <EmptyState glyph={<TypeIcon kind={{ entity: kind }} size={20} />} action={<a className="fb-btn" href={href({ screen: 'library', tab: kind })}>Back to {m.plural.toLowerCase()}</a>}>
          There is no {m.word.toLowerCase()} called "{name}" in the Library.
        </EmptyState>
      </div>
    );
  return (
    <div className={`fb-page fb-ent${edit ? ' is-editing' : ''}`}>
      <EntityHead kind={kind} e={e} edit={edit} />
      <div className="x-main">
        <EntityBody kind={kind} e={e} edit={edit} />
        {edit ? <DeleteEntity kind={kind} name={e.name} /> : null}
      </div>
      <UsedIn doc={doc} kind={kind} name={e.name} />
    </div>
  );
}
