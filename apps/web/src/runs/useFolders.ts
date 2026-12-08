/**
 * The Run dialog's repository list (design-2 §1.2): the rows the server may use, the picked one,
 * a blocked row's one fix, and adding a folder or a new repository. The rows are read once when
 * the dialog opens and again after each change, and the changed repo is picked when it can be.
 * FLOW-76: the rows come at once with no git; each row's git state is asked on its own and filled
 * in as it answers, so no row waits for the slowest repository. A picked row's plan waits for that
 * row only (`ready`).
 */
import { useEffect, useRef, useState } from 'react';
import type { RepoClone } from '@flowbench/schema';
import { errorText } from '../server/http';
import { addFolder, cloneRepo, createRepo, dismissClone, newRepo, pickPlace, readFolderGit, readFolderRows, removeFolder, type FolderGit, type ListedFolder } from './api';
import { carryGit, defaultFolder, fillGit, folderOrder, folderState, readyFolder, repoNameProblem, settlePick, type FolderState } from './dialogModel';


/** How often the list is read again while a repository is being cloned (RR4). */
export const CLONE_POLL_MS = 2000;

/** The form that adds a repository in the repositories folder (ADR-0044): a clone of an address, or a new one. */
export type Adder = { kind: 'clone' | 'new'; url: string; name: string; error?: string };

export function useFolders({ project, folder }: { project: string; folder?: string }) {
  const [folders, setFolders] = useState<ListedFolder[] | undefined>();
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
  /** Counts the picks a fix, an add or a new repo made, so the same repo picked again is checked again (QA P10-2). */
  const [picks, setPicks] = useState(0);
  const [fixing, setFixing] = useState<string | undefined>();
  const [fixNote, setFixNote] = useState<{ path: string; text: string; error?: boolean } | undefined>();
  /** ADR-0044: the repositories folder the app adds to, and its clones; unset where there is none. */
  const [into, setInto] = useState<string | undefined>();
  const [clones, setClones] = useState<RepoClone[]>([]);
  const [adder, setAdder] = useState<Adder | undefined>();
  /** The names being cloned at the last read: one gone from the list since has finished. */
  const cloning = useRef<string[]>([]);
  /** The rows whose git is being asked now: a read while one is asked waits for that answer instead of asking again, so a slow repository still answers while the list is read every few seconds. */
  const asking = useRef(new Set<string>());
  /** The rows as last drawn, for a read that lands later (its closure may be older). */
  const shown = useRef<ListedFolder[] | undefined>(undefined);
  shown.current = folders;
  /** The person picked a row themselves: a row's git that answers later never picks another for them. */
  const hand = useRef(false);
  /** The row the last read asked for, picked once its git says it can run. */
  const wanted = useRef<string | undefined>(undefined);
  const stateOf = (f: ListedFolder): FolderState => folderState(f);
  /** The person's own pick. */
  const choose = (p: string) => {
    hand.current = true;
    setPath(p);
  };

  /** Asks each of `paths`' git on its own and fills its row in as it answers (FLOW-76). */
  const check = (paths: string[]) => {
    const fill = (at: string, got: { git: FolderGit } | { error: string }) => {
      asking.current.delete(at);
      setFolders((fs) => fs && fillGit(fs, at, got));
    };
    for (const at of paths.filter((p) => !asking.current.has(p))) {
      asking.current.add(at);
      void readFolderGit(at).then(
        (git) => fill(at, { git }),
        (e: unknown) => fill(at, { error: errorText(e, 'Its git state did not answer.') }),
      );
    }
  };

  /** Reads the rows again. `pick` (after a fix, an add, a new repo) picks `want`; otherwise a row the
   *  person already picked stays picked while it can still be used: a read that lands late (the
   *  dialog's first read, twice in development) never replaces their choice. */
  const reread = (want: string | undefined, pick = true): Promise<void> =>
    readFolderRows(project).then(
      (r) => {
        // an older server answers each row with its git; otherwise each is asked on its own
        const ask = r.folders.filter((f) => f.git === undefined).map((f) => f.path);
        const rows = carryGit(r.folders, shown.current);
        const ok = (f: ListedFolder) => folderState(f).ok;
        const sorted = folderOrder(rows, ok);
        setFolders(sorted);
        check(ask);
        setCanAdd(!!r.canAdd);
        setAddHow(r.addHow);
        setPlace((p) => p ?? r.place);
        setInto(r.into);
        const now = r.clones ?? [];
        setClones(now);
        // a clone that finished since the last read: its repository is picked, and says so
        const done = sorted.find((f) => cloning.current.includes(f.name) && !now.some((c) => c.name === f.name));
        cloning.current = now.filter((c) => c.state === 'cloning').map((c) => c.name);
        if (done) setFixNote({ path: done.path, text: `Cloned ${done.name}.` });
        const target = done ? done.path : want;
        const keep = !pick && !done;
        if (!keep) hand.current = false;
        wanted.current = target;
        const next = defaultFolder(sorted, ok, target);
        setPath((cur) => (keep && cur !== undefined && sorted.some((f) => f.path === cur && ok(f)) ? cur : next));
        if (!keep) setPicks((n) => n + 1);
        // a repo just added but blocked (not a git repo): its row is shown, with why
        if (target && !next) document.querySelector<HTMLElement>(`[data-folder="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'nearest' });
      },
      (e: Error) => setLoadErr(e.message),
    );
  // FLOW-76: as rows' git answers, a picked row that cannot run is let go, and with nothing picked
  // by hand the dialog picks for you once every row has answered
  useEffect(() => {
    if (!folders) return;
    const next = settlePick(folders, path, { hand: hand.current, want: wanted.current });
    if ('same' in next) return;
    setPath(next.path);
    // the repo just asked for cannot run: its row is shown, with why
    if (path !== undefined && path === wanted.current) document.querySelector<HTMLElement>(`[data-folder="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [folders, path]);
  const ready = readyFolder(folders, path);
  useEffect(() => {
    void reread(folder, false);
    // Once, when the dialog opens.
  }, []);
  // while a repository is being cloned, the list is read again until it is there (or failed)
  const anyCloning = clones.some((c) => c.state === 'cloning');
  useEffect(() => {
    if (!anyCloning) return;
    const t = setTimeout(() => void reread(undefined, false), CLONE_POLL_MS);
    return () => clearTimeout(t);
  }, [anyCloning, clones]);

  /** ADR-0044: clone an address, or make a new repository, in the repositories folder. */
  const addIn = async () => {
    if (!adder) return;
    if (adder.kind === 'new') {
      const bad = repoNameProblem(adder.name, folders?.map((f) => f.name));
      if (bad) return setAdder({ ...adder, error: bad });
    } else if (!adder.url.trim()) return setAdder({ ...adder, error: 'Paste the repository\'s https address.' });
    setAdding('new');
    try {
      if (adder.kind === 'new') {
        const r = await createRepo(adder.name.trim());
        setAdder(undefined);
        await reread(r.path);
        setFixNote({ path: r.path, text: r.text });
      } else {
        // the list shows it cloning, then the repository (or why it failed)
        await cloneRepo(adder.url.trim(), adder.name);
        setAdder(undefined);
        setAddNote(undefined);
        await reread(undefined, false);
      }
    } catch (e) {
      setAdder({ ...adder, error: errorText(e, adder.kind === 'new' ? 'The repository could not be made.' : 'It could not be cloned.') });
    } finally {
      setAdding(undefined);
    }
  };
  const dismiss = async (name: string) => {
    try {
      await dismissClone(name);
    } finally {
      await reread(undefined, false);
    }
  };

  /** A row's one action, taking a folder added here off the list (ADR-0048: nothing writes the folder); then the rows are read again. */
  const fix = async (f: ListedFolder) => {
    setFixing(f.path);
    setFixNote(undefined);
    try {
      const text = await removeFolder(f.path);
      setFixNote({ path: f.path, text });
      await reread(path);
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

  /** Reads the rows again, keeping the picked one (a row's "Look again"). */
  const lookAgain = (): Promise<void> => reread(path, false);
  return { lookAgain, picks, folders, ready, choose, canAdd, addHow, place, creating, setCreating, adding, addNote, loadErr, path, setPath, fixing, fixNote, stateOf, fix, addExisting, changePlace, create, into, clones, adder, setAdder, addIn, dismiss };
}
