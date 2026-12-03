/**
 * The Run dialog's repository list (design-2 §1.2): the rows the server may use, the picked one,
 * a blocked row's one fix, and adding a folder or a new repository. The rows are read once when
 * the dialog opens and again after each change, and the changed repo is picked when it can be.
 */
import { useEffect, useState } from 'react';
import { errorText } from '../server/http';
import { addFolder, fixFolder, newRepo, pickPlace, readFolders, removeFolder, type RunFolder } from './api';
import { folderOrder, folderState, repoNameProblem, type FolderState } from './dialogModel';

export type FolderFix = 'switch' | 'undress' | 'init' | 'stash' | 'remove';

export function useFolders({ project, harness, folder }: { project: string; harness: { name: string; hash?: string }; folder?: string }) {
  const [folders, setFolders] = useState<RunFolder[] | undefined>();
  const [canAdd, setCanAdd] = useState(false);
  const [place, setPlace] = useState<string | undefined>();
  /** The server's words for adding a repository where this page cannot add one. */
  const [addHow, setAddHow] = useState<string | undefined>();
  /** The new-repository form, when open: its name and any error. */
  const [creating, setCreating] = useState<{ name: string; error?: string } | undefined>();
  const [adding, setAdding] = useState<'add' | 'place' | 'new' | undefined>();
  const [addNote, setAddNote] = useState<{ text: string; error?: boolean } | undefined>();
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const [path, setPath] = useState<string | undefined>();
  const [fixing, setFixing] = useState<string | undefined>();
  const [fixNote, setFixNote] = useState<{ path: string; text: string; error?: boolean } | undefined>();
  const stateOf = (f: RunFolder): FolderState => folderState(f, harness);

  /** Reads the rows again. `pick` (after a fix, an add, a new repo) picks `want`; otherwise a row the
   *  person already picked stays picked while it can still be used: a read that lands late (the
   *  dialog's first read, twice in development) never replaces their choice. */
  const reread = (want: string | undefined, pick = true) =>
    readFolders(project).then(
      (r) => {
        const ok = (f: RunFolder) => folderState(f, harness).ok;
        const sorted = folderOrder(r.folders, ok);
        setFolders(sorted);
        setCanAdd(!!r.canAdd);
        setAddHow(r.addHow);
        setPlace((p) => p ?? r.place);
        const next = (sorted.find((f) => f.path === want && ok(f)) ?? sorted.find((f) => f.recent && ok(f)))?.path;
        setPath((cur) => (!pick && cur !== undefined && sorted.some((f) => f.path === cur && ok(f)) ? cur : next));
        // a repo just added but blocked (not a git repo yet): its row is shown, its fix next to it
        if (want && !next) document.querySelector<HTMLElement>(`[data-folder="${CSS.escape(want)}"]`)?.scrollIntoView({ block: 'nearest' });
      },
      (e: Error) => setLoadErr(e.message),
    );
  useEffect(() => {
    void reread(folder, false);
    // Once, when the dialog opens.
  }, []);

  /** A blocked row's one fix: the server does it, then the rows are read again and the fixed repo is picked. */
  const fix = async (f: RunFolder, action: FolderFix) => {
    setFixing(f.path);
    setFixNote(undefined);
    try {
      const text = action === 'remove' ? await removeFolder(f.path) : await fixFolder(f.path, action);
      setFixNote({ path: f.path, text });
      await reread(action === 'remove' ? path : f.path);
    } catch (e) {
      setFixNote({ path: f.path, text: errorText(e, 'That did not work.'), error: true });
    } finally {
      setFixing(undefined);
    }
  };

  /** The server opens the computer's folder picker and waits for the person there. */
  const addExisting = async () => {
    setAdding('add');
    setAddNote(undefined);
    try {
      const r = await addFolder();
      if (r.path) {
        await reread(r.path);
        setFixNote({ path: r.path, text: r.text ?? 'Added.' });
      }
    } catch (e) {
      setAddNote({ text: errorText(e, 'The folder could not be added.'), error: true });
    } finally {
      setAdding(undefined);
    }
  };
  const changePlace = async () => {
    setAdding('place');
    try {
      const r = await pickPlace();
      if (r.path) setPlace(r.path);
    } catch (e) {
      setCreating((c) => c && { ...c, error: errorText(e, 'The folder picker did not open.') });
    } finally {
      setAdding(undefined);
    }
  };
  const create = async () => {
    if (!creating || !place) return;
    const bad = repoNameProblem(creating.name, folders?.map((f) => f.name));
    if (bad) return setCreating({ ...creating, error: bad });
    setAdding('new');
    try {
      const r = await newRepo(creating.name.trim(), place);
      setCreating(undefined);
      await reread(r.path);
      setFixNote({ path: r.path, text: r.text });
    } catch (e) {
      setCreating({ ...creating, error: errorText(e, 'The repository could not be made.') });
    } finally {
      setAdding(undefined);
    }
  };

  return { folders, canAdd, addHow, place, creating, setCreating, adding, addNote, loadErr, path, setPath, fixing, fixNote, stateOf, fix, addExisting, changePlace, create };
}
