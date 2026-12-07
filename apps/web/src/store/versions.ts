/** The open project's published versions for the UI (the Registry holds the truth: projects.ts), and the
 *  one way to open an earlier version as a draft (the header menu and the Versions pages share it). */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { editor } from './editor';
import type { SavedVersion, Verdict } from './persist';

export const versions = createStore<{ list: SavedVersion[]; set: (list: SavedVersion[]) => void }>()((set) => ({
  list: [],
  set: (list) => set({ list }),
}));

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
  if (list[0]?.n === n) return 'The latest version: Edit opens it as a draft';
  if (editor().getState().draft) return 'Save or discard the open draft first';
  return undefined;
}

/** Open an earlier version as a draft on top of the latest; Save version makes it the next one.
 *  The harness version only goes forward: the restored draft keeps the latest one. */
export function openAsDraft(n: number): boolean {
  const list = versions.getState().list;
  const v = versionOf(list, n);
  const st = editor().getState();
  if (!v || cannotOpenAsDraft(n)) return false;
  st.startDraft();
  const doc = structuredClone(v.doc);
  doc.harness = { ...doc.harness, version: st.doc.harness.version };
  st.applyAgent(doc, `restore-v${n}`);
  st.toast(`v${n} is open as a draft. Save version makes it v${(list[0]?.n ?? 0) + 1}.`);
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
  if (versions.getState().list[0]?.n !== n) return false;
  st.startDraft();
  return true;
}
