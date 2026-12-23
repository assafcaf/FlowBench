/** The open project's published versions for the UI (the Registry holds the truth: projects.ts), and the
 *  one way to open an earlier version as a draft (the header menu and the Versions pages share it). */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { bumpPatch, editor } from './editor';
import type { SavedVersion, Verdict } from './persist';

/** Where the Registry's draft stands (ADR-0065): the version it started from and its branch. */
export interface DraftFrom {
  n: number;
  branch: string;
}

export const versions = createStore<{ list: SavedVersion[]; from: DraftFrom | null; set: (list: SavedVersion[]) => void; setFrom: (from: DraftFrom) => void }>()((set) => ({
  list: [],
  from: null,
  set: (list) => set({ list }),
  setFrom: (from) => set({ from }),
}));

/** The branch a version is on (`main` when the Registry names none). */
export const branchOf = (v: Pick<SavedVersion, 'branch'>): string => v.branch ?? 'main';

/** Where the draft stands: the version it started from (the newest when the Registry has not said). */
export const draftFrom = (): DraftFrom | undefined => {
  const s = versions.getState();
  const newest = s.list[0];
  return s.from ?? (newest ? { n: newest.n, branch: branchOf(newest) } : undefined);
};

export const useDraftFrom = (): DraftFrom | null => useStore(versions, (s) => s.from);

/**
 * What a version is compared with by default (ADR-0065): its parent, the version it came from;
 * for one whose parent was not recorded, the version before it, said as such.
 */
export function compareBase(list: SavedVersion[], v: SavedVersion): { v: SavedVersion; parent: boolean } | undefined {
  const parent = v.parent === undefined ? undefined : versionOf(list, v.parent);
  if (parent) return { v: parent, parent: true };
  const before = versionBefore(list, v.n);
  return before ? { v: before, parent: false } : undefined;
}

export const useVersions = (): SavedVersion[] => useStore(versions, (s) => s.list);

/**
 * Why saved version `n` won't run, in the Registry's own words (undefined: it runs). The one
 * sentence the Run button and the version's page say; never worked out from the document here.
 */
export function wontRun(n: number, verdict: Verdict): string | undefined {
  if (verdict.runnable) return undefined;
  const first = verdict.problems[0];
  return `v${String(n)} won't run yet${first ? `: ${first.message}` : ''}`;
}

/** One version by number (undefined when it is not kept). */
export const versionOf = (list: SavedVersion[], n: number): SavedVersion | undefined => list.find((v) => v.n === n);

/** The version kept before `n` (the one it was saved on top of), if any. */
export const versionBefore = (list: SavedVersion[], n: number): SavedVersion | undefined => list.filter((v) => v.n < n).sort((a, b) => b.n - a.n)[0];

/** Why `n` cannot open as a draft now (undefined: it can). */
export function cannotOpenAsDraft(n: number): string | undefined {
  const list = versions.getState().list;
  if (!versionOf(list, n)) return `v${n} is no longer kept`;
  if (draftFrom()?.n === n) return `The draft stands on v${n}: Edit opens it`;
  if (editor().getState().draft) return 'Save or discard the open draft first';
  return undefined;
}

/**
 * Moves the Registry's draft to version `n` (on `branch`, or n's own) and shows `n` with no draft
 * open, then runs `then` in the same write queue (projects.ts sets it; ADR-0065). Without one, `then`
 * runs at once.
 */
type DraftStarter = (n: number, branch: string | undefined, then: () => void) => void;
let starter: DraftStarter | undefined;
export function setDraftStarter(s: DraftStarter | undefined): void {
  starter = s;
}

/**
 * Open an earlier version as a draft (ADR-0065): the Registry's draft starts from `n`, on `branch`
 * when one is named (a new branch, or one whose newest version is `n`), else on n's own branch, so
 * the version it makes names `n` as its parent. The harness version only goes forward: the draft
 * takes the one after the newest's, so two branches never release the same one.
 */
export function openAsDraft(n: number, branch?: string): boolean {
  const list = versions.getState().list;
  const v = versionOf(list, n);
  if (!v || cannotOpenAsDraft(n)) return false;
  const newestVersion = list[0]?.doc.harness.version ?? v.doc.harness.version;
  const start = (): void => {
    const st = editor().getState();
    st.startDraft();
    const doc = structuredClone(v.doc);
    doc.harness = { ...doc.harness, version: bumpPatch(newestVersion) };
    st.applyAgent(doc, `restore-v${n}`);
    st.toast(`v${n} is open as a draft${branch ? ` on the new branch ${branch}` : ''}. Save version makes it v${(list[0]?.n ?? 0) + 1}.`);
  };
  if (starter) starter(n, branch, start);
  else start();
  return true;
}

/**
 * ADR-0058, P7-2: version `n`, which cannot run as it is kept and does not compile today, opened in
 * the editor as a draft to fix: an earlier version on top of the latest, the latest as Edit opens
 * it. A draft already open stays as it is (the person's own work is never replaced); answers
 * whether a draft is open now.
 */
export function draftToFix(n: number): boolean {
  const st = editor().getState();
  if (st.draft) {
    // the person's own draft is never replaced: it opens, and says so
    st.toast(`Your open draft is shown: change what v${n}'s problem names there, and save a version.`);
    return true;
  }
  if (cannotOpenAsDraft(n) === undefined) return openAsDraft(n);
  if (draftFrom()?.n !== n) return false;
  st.startDraft();
  return true;
}
