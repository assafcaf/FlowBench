/**
 * The Inbox (notification center): every open needs-you request of every run, across projects.
 * Pure: `inboxGroups` turns the run summaries and their open items into project › run › request,
 * newest first at every level (Linear and GitHub inboxes: newest on top; grouped by where the
 * work lives, as GitHub groups notifications by repository). Each request names who asks, so
 * several agents of one run read apart. Nothing here is fetched or stored: runs/store.ts holds it.
 */
import type { NeedsItem, RunSummary } from './api';
import { cardView } from './needsModel';

export interface InboxRequest {
  item: NeedsItem;
  /** "Approve design · asks tech-lead", the run page card's own head. */
  head: string;
  /** The question's first line. */
  line: string;
}

export interface InboxRun {
  run: RunSummary;
  /** Its open requests, newest first. */
  requests: InboxRequest[];
  /** Open requests the server counts that are not read yet (the run still opens). */
  unread: number;
  /** The newest request's time (ms); the run's start when none is read yet. */
  newest: number;
}

export interface InboxGroup {
  /** The project id; undefined for runs started before runs belonged to a project. */
  project?: string;
  name: string;
  runs: InboxRun[];
  /** Open requests in the group. */
  count: number;
  newest: number;
}

export const NO_PROJECT = 'Before projects';

const t = (iso: string): number => {
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
};

/** The first non-empty line, without Markdown heading, list, bold or code marks: a one-line preview. */
export const firstLine = (text: string): string =>
  (text.split('\n').find((l) => l.trim()) ?? '')
    .trim()
    .replace(/^(#{1,6}\s+|[-*]\s+|>\s+)/, '')
    .replace(/\*\*|__|`/g, '')
    .trim();

/**
 * Project › run › request, newest first. `items` holds the open items of each run that has some
 * (answered and expired ones are left out again here); `nameOf` gives a project's name, or
 * undefined for a project this browser does not have (its id is shown).
 */
export function inboxGroups(runs: RunSummary[], items: Record<string, NeedsItem[]>, nameOf: (project: string) => string | undefined): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  for (const run of runs) {
    if (run.open <= 0) continue;
    const open = (items[run.rid] ?? []).filter((i) => !i.answered && !i.expired).sort((a, b) => t(b.since) - t(a.since));
    const requests = open.map((item) => ({ item, head: cardView(item, Date.now(), false).head, line: firstLine(item.question) }));
    const entry: InboxRun = { run, requests, unread: Math.max(0, run.open - requests.length), newest: requests.length ? t(requests[0]!.item.since) : t(run.startedAt) };
    const key = run.project ?? '';
    const g = groups.get(key) ?? { ...(run.project ? { project: run.project } : {}), name: run.project ? (nameOf(run.project) ?? run.project) : NO_PROJECT, runs: [], count: 0, newest: 0 };
    g.runs.push(entry);
    g.count += Math.max(run.open, requests.length);
    g.newest = Math.max(g.newest, entry.newest);
    groups.set(key, g);
  }
  const out = [...groups.values()];
  for (const g of out) g.runs.sort((a, b) => b.newest - a.newest);
  return out.sort((a, b) => b.newest - a.newest);
}

/** Every open request in the Inbox. */
export const inboxCount = (groups: InboxGroup[]): number => groups.reduce((n, g) => n + g.count, 0);
