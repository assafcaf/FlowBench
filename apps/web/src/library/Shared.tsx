/**
 * The shared Library on the Library pages (docs/library-spec.md §6). The project's own copies stay
 * in its document; these are the two ways between them and the Library:
 * - "From the Library" lists the Library's entities of the tab's type; adding one copies its newest
 *   definition into the draft (a taken name gets the next free one).
 * - On an entity page, how the copy stands (up to date, vN available, "Copy of Library v1 · changed
 *   here", not in the Library) as glyph + word, with the actions that state calls for. The file
 *   records which Library version each copy came from (`library.from`, by content hash).
 * Quiet by design: nothing shows when the Library has nothing to say.
 */
import type { Definition } from '@flowbench/contracts';
import type { LibraryBase, McpServerDef, PluginDef, WorkflowFile } from '@flowbench/schema';
import { useEffect, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { setBase } from '@flowbench/core';
import { entitiesOf, uniqueName, type AnyEntity } from '../store/ops';
import { entityHref } from '../store/route';
import { Badge } from '../ui/Chip';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { library, saveToLibrary, standingFor, type LibraryClient, type Shared, type Standing } from './service';

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Copies a Library definition into the document as `kind`, under its own name or the next free one;
 * a plugin's servers get free names too (one namespace, F2). Answers the name it got.
 */
export function copyIntoDoc(d: WorkflowFile, kind: EntityKind, definition: Definition): string {
  const copy = structuredClone(definition) as unknown as AnyEntity;
  copy.name = uniqueName(definition.name, entitiesOf(d, kind).map((e) => e.name));
  if (kind === 'plugin') {
    const servers = new Set(entitiesOf(d, 'plugin').flatMap((e) => (e as PluginDef).servers.map((s) => s.name)));
    for (const s of (copy as PluginDef).servers) {
      s.name = uniqueName(s.name, [...servers]);
      servers.add(s.name);
    }
  }
  const lib = d.library as unknown as Record<string, AnyEntity[] | undefined>;
  (lib[COLLECTION[kind]] ??= []).push(copy);
  return copy.name;
}

/** Replaces the copy called `name` with `definition` (taking a newer Library version), keeping its name. */
export function replaceInDoc(d: WorkflowFile, kind: EntityKind, name: string, definition: Definition): void {
  const list = (d.library as unknown as Record<string, AnyEntity[] | undefined>)[COLLECTION[kind]] ?? [];
  const i = list.findIndex((e) => e.name === name);
  if (i >= 0) list[i] = { ...(structuredClone(definition) as unknown as AnyEntity), name };
}

async function addShared(kind: EntityKind, name: string): Promise<void> {
  const st = editor().getState();
  try {
    const got = await library().get(kind, name);
    editThen(() => {
      let as = '';
      editor().getState().edit((d) => {
        as = copyIntoDoc(d, kind, got.definition);
        // Where the copy came from (ADR-0015 provenance); a copy under another name is its own entity.
        if (as === got.definition.name) setBase(d, kind, as, { version: got.latest, hash: got.hash });
      });
      location.hash = entityHref(kind, as);
    });
  } catch (e) {
    st.toast(`Not added. ${said(e)}`);
  }
}

/**
 * P13-2: "Define it in the Library" for a server only the engine defines (Settings › Runs). The
 * person creates a plugin in the Library, as any create of theirs, holding that one server under
 * the engine's name (so the engine's entry replaces it by name when a step runs, ADR-0047); the
 * project takes a copy of it, as "From the Library" does, and its page opens to fill in the
 * `${NAME}` slots and what it provides. A refusal (a name the Library has) is said, nothing added.
 */
export async function defineInLibrary(server: McpServerDef, c: Pick<LibraryClient, 'create'> = library()): Promise<void> {
  const st = editor().getState();
  const name = uniqueName(server.name, entitiesOf(st.doc, 'plugin').map((e) => e.name));
  const definition = { name, description: `The engine's own tool server "${server.name}". The engine's definition (FLOWBENCH_ENGINE_SERVERS) replaces this one by name when a step runs.`, servers: [structuredClone(server)] };
  try {
    const made = await c.create('plugin', definition, `Defined from the engine's own tool server "${server.name}" in Settings › Runs.`);
    editThen(() => {
      let as = '';
      editor().getState().edit((d) => {
        as = copyIntoDoc(d, 'plugin', definition);
        if (as === definition.name) setBase(d, 'plugin', as, { version: made.latest, hash: made.hash });
      });
      location.hash = entityHref('plugin', as);
    });
  } catch (e) {
    st.toast(`Not defined in the Library. ${said(e)}`);
  }
}

/** "From the Library": the Library's entities of this type, each added with one click. */
export function FromLibrary({ kind, onClose }: { kind: EntityKind; onClose: () => void }) {
  const [items, setItems] = useState<Shared[] | string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    library()
      .list(kind)
      .then((x) => live && setItems(x))
      .catch((e: unknown) => live && setItems(said(e)));
    return () => {
      live = false;
    };
  }, [kind]);
  const m = ENTITY[kind];
  return (
    <section className="fb-pgal" aria-label="From the Library" data-shared={kind}>
      <div className="x-gh">
        <h2>From the Library</h2>
        <span className="x-sub">Shared across projects. Adding one keeps a copy in this project.</span>
        <Button kind="quiet" small onClick={onClose} aria-label="Close">
          <Icon name="close" size={14} />
        </Button>
      </div>
      {items === undefined ? (
        <p className="x-sub">Reading the Library…</p>
      ) : typeof items === 'string' ? (
        <p className="x-sub">{items}</p>
      ) : items.length === 0 ? (
        <p className="x-sub">The Library has no {m.plural.toLowerCase()} yet. Save one from its page.</p>
      ) : (
        <ul className="x-grid">
          {items.map((s) => (
            <li key={s.name}>
              <button type="button" className="fb-lcard" onClick={() => void addShared(kind, s.name)}>
                <span className="x-top">
                  <TypeIcon kind={{ entity: kind }} size={16} />
                  <span className="x-name">{s.name}</span>
                </span>
                {s.description ? <span className="x-blurb">{s.description}</span> : null}
                <span className="x-foot">v{s.latest}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const TONE: Record<Standing['state'], 'done' | 'needs' | 'neutral'> = { current: 'done', behind: 'needs', changed: 'neutral', new: 'neutral' };
const ICON = { current: 'check', behind: 'download', changed: 'edit', new: 'library' } as const;

/** Records where the open file's copy came from, in the draft (the copy itself is unchanged). */
function recordBase(kind: EntityKind, name: string, base: LibraryBase): void {
  editThen(() => editor().getState().edit((d) => setBase(d, kind, name, base)));
}

/**
 * How this copy stands against the Library, and the actions that state calls for: save it (a new
 * entity, or the next version), take the newest version, or both when the copy was changed here.
 */
export function LibraryStanding({ kind, e }: { kind: EntityKind; e: AnyEntity }) {
  const [standing, setStanding] = useState<Standing | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const definition = e as unknown as Definition;
  // the recorded object itself (a stable reference between renders), not a copy
  const base = useEditor((s) => s.doc.library.from?.[COLLECTION[kind]]?.[e.name]);
  const key = JSON.stringify([e, base]);
  useEffect(() => {
    let live = true;
    standingFor(library(), kind, definition, base)
      .then((x) => live && setStanding(x))
      // a Library that does not answer says nothing here: the page is the project's copy
      .catch(() => live && setStanding(undefined));
    return () => {
      live = false;
    };
  }, [kind, key]);
  if (!standing) return null;
  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveToLibrary(library(), kind, definition, '');
      recordBase(kind, e.name, saved);
      setStanding({ state: 'current', word: 'Up to date' });
      editor().getState().toast(`Saved to the Library as v${String(saved.version)}.`);
    } catch (x) {
      editor().getState().toast(`Not saved. ${said(x)}`);
    } finally {
      setBusy(false);
    }
  };
  const take = async () => {
    try {
      const got = await library().get(kind, e.name);
      editThen(() =>
        editor()
          .getState()
          .edit((d) => {
            replaceInDoc(d, kind, e.name, got.definition);
            setBase(d, kind, e.name, { version: got.latest, hash: got.hash });
          }),
      );
      // Taking the newest over a changed copy drops what was changed here: Undo brings it back.
      if (standing.state === 'changed') editor().getState().toast(`Took Library v${String(got.latest)} of ${e.name}; the changes made here are gone.`, true);
    } catch (x) {
      editor().getState().toast(`Not updated. ${said(x)}`);
    }
  };
  return (
    <span className="fb-chiprow" data-standing={standing.state}>
      <Badge tone={TONE[standing.state]} icon={ICON[standing.state]}>
        {standing.word}
      </Badge>
      {standing.state === 'new' ? (
        <Button kind="quiet" small disabled={busy} onClick={() => void save()}>
          Save to the Library
        </Button>
      ) : standing.state === 'changed' ? (
        <>
          <Button kind="quiet" small disabled={busy} onClick={() => void save()}>
            Publish to the Library as v{standing.latest + 1}
          </Button>
          <Button kind="quiet" small disabled={busy} onClick={() => void take()}>
            Take Library&apos;s newest (v{standing.latest})
          </Button>
        </>
      ) : standing.state === 'behind' ? (
        <Button kind="quiet" small onClick={() => void take()}>
          Use v{standing.latest}
        </Button>
      ) : null}
    </span>
  );
}
