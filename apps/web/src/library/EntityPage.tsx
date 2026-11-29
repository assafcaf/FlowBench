/**
 * A Library entity page (round 2): the entity as a picture of what it is and how it is used.
 * Head (type, name, description, usage and problem state) → what it is (EntityBody: the agent's
 * composition card and role prompt, a skill's SKILL.md, a script's code, an artifact's facets) →
 * Used in (one mini-graph per use, the using block highlighted, plus what that block adds) and a
 * relations rail drawn as a small graph. One layout for reading and editing (design-system F8):
 * Edit turns values into controls where they stand.
 * Patterns: Backstage entity page + relations card, Figma main component page, Linear/Vercel detail.
 */
import type { Slug } from '@flowbench/schema';
import { editor, useEditor } from '../store/editor';
import { entitiesOf, entityOf, renameEntity, slugify, uniqueName, usagesOf, type AnyEntity } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Badge, TypeTile } from '../ui/Chip';
import { Button, CommitInput, EmptyState, TextArea } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { ENTITY, type EntityKind } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { DeleteEntity, EntityBody, editEntity } from './EntityForm';
import { problemsOf, referencedBy, RelationRail, UsedIn } from './Relations';
import './library.css';

export { referencedBy, referencesOf } from './Relations';

/** The page head: tile, kind, name, description and state; while editing, the name and
 *  description are their inputs in the same place. */
function EntityHead({ kind, e, edit }: { kind: EntityKind; e: AnyEntity; edit: boolean }) {
  const m = ENTITY[kind];
  const name = e.name;
  const blurb = 'description' in e ? e.description : undefined;
  const doc = useEditor((s) => s.doc);
  const problems = problemsOf(useDiagnostics(), kind, name);
  const errors = problems.filter((d) => d.level === 'error').length;
  const uses = usagesOf(doc, kind, name);
  const blocks = new Set(uses.map((u) => `${u.workflow}/${u.step}`)).size;
  const refs = referencedBy(doc, kind, name).length;
  const rename = (v: string) => {
    const st = editor().getState();
    const to = uniqueName(slugify(v, kind), entitiesOf(st.doc, kind).map((x) => x.name).filter((n) => n !== name));
    if (to === name) return;
    st.edit((d) => renameEntity(d, kind, name, to));
    history.replaceState(null, '', entityHref(kind, to));
    st.navigate({ screen: 'entity', kind, name: to, edit: false });
  };
  return (
    <header className="fb-ent-head">
      <TypeTile kind={kind} size={48} />
      <div className="x-t">
        <div className="x-kind">
          <a href={href({ screen: 'library', tab: kind })}>{m.plural}</a>
        </div>
        {edit ? (
          <h1>
            <CommitInput mono value={name} onCommit={rename} ariaLabel="Name" />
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
          ) : (
            <p className="x-desc">No description yet.</p>
          )
        ) : null}
        <div className="x-stats">
          {blocks ? (
            <a
              className="x-stat"
              href="#used-in"
              onClick={(ev) => {
                ev.preventDefault();
                document.getElementById('used-in')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              <Icon name="uses" size={12} />
              Used in {blocks} block{blocks > 1 ? 's' : ''}
            </a>
          ) : refs ? (
            <span className="x-stat">
              <Icon name="uses" size={12} />
              No block uses it directly; {refs} Library {refs > 1 ? 'entities do' : 'entity does'}
            </span>
          ) : (
            <Badge>Unused</Badge>
          )}
          {problems.length ? (
            <Badge tone={errors ? 'failed' : 'needs'} title={problems.map((d) => d.message).join('\n')}>
              {errors ? `${errors} error${errors > 1 ? 's' : ''}` : `${problems.length} warning${problems.length > 1 ? 's' : ''}`}
            </Badge>
          ) : null}
        </div>
      </div>
      {edit ? null : (
        <div className="x-acts">
          <Button onClick={() => editThen()} title={`Edit this ${m.word.toLowerCase()} in the draft`}>
            <Icon name="edit" size={14} /> Edit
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
        <EmptyState glyph={<TypeIcon kind={{ entity: kind }} size={24} />} action={<a className="fb-btn" href={href({ screen: 'library', tab: kind })}>Back to {m.plural.toLowerCase()}</a>}>
          There is no {m.word.toLowerCase()} called "{name}" in the Library.
        </EmptyState>
      </div>
    );
  return (
    <div className={`fb-page fb-ent${edit ? ' is-editing' : ''}`}>
      <div className="x-main">
        <EntityHead kind={kind} e={e} edit={edit} />
        <EntityBody kind={kind} e={e} edit={edit} />
        <UsedIn doc={doc} kind={kind} name={e.name} />
        {edit ? <DeleteEntity kind={kind} name={e.name} /> : null}
      </div>
      <RelationRail doc={doc} kind={kind} name={e.name} skipUses={kind === 'agent'} />
    </div>
  );
}
