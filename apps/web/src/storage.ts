/**
 * The app's browser storage: per-browser conveniences (preferences, the Assistant panel's layout, the last
 * compile), never anything that must persist. Storage can be off or full (a private window), so
 * every read falls back and every write may do nothing. The keys are kept as they were, so values
 * saved before still load. (Projects, their draft and their versions are kept by the Registry:
 * store/projects.ts; registry/legacy.ts moves what the old app kept here, once.)
 */

/** Every key outside store/: one place to see what the app keeps in this browser. */
export const KEYS = {
  theme: 'flowbench.theme',
  rail: 'flowbench.rail',
  layout: 'flowbench.layout',
  assistantOpen: 'flowbench.claude',
  assistantFull: 'flowbench.claude.full',
  talkWidth: 'flowbench.talk.width',
  talkWide: 'flowbench.talk.wide',
  bandHeight: 'flowbench.runGraph.height',
  lastCompile: 'flowbench.lastCompile.v1',
  /** The name and address a person gave for their commits of a run's work when their repository named none (a prefill only). */
  commitAuthor: 'flowbench.commitAuthor.v1',
  /** The project this browser opened last (the Registry keeps the projects). */
  openProject: 'flowbench.openProject',
  /** The last dress of a project into a repo. */
  dress: (project: string) => `flowbench.dress.${project}.v1`,
} as const;

/** The stored text, or null when there is none or storage is off. */
export function readText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Stores `value`; null removes the key. Does nothing when storage is off or full. */
export function writeText(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* a convenience: not kept this time */
  }
}

/** The stored JSON, or `fallback` when there is none, it does not parse, or storage is off. */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Stores `value` as JSON; null removes the key. */
export function writeJson(key: string, value: unknown): void {
  let text: string | null;
  try {
    text = value === null ? null : JSON.stringify(value);
  } catch {
    return;
  }
  writeText(key, text);
}
