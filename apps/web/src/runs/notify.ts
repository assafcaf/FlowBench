/**
 * Telling you a run needs you (design §4, Notifications). Only a new open item notifies (never a
 * step change or a retry); where you are decides how:
 *   - on that run's page: nothing (the card appears there);
 *   - the app visible on another page: one toast with Open;
 *   - the tab hidden with permission granted: a system notification tagged with the item id,
 *     closed when the item is answered or the page becomes visible.
 * A run that ends (Done, Failed, Abandoned) gets a passive toast when you are not on it.
 * `notifyPlan` and `endPlan` are pure; `createNotifier` does the side effects.
 */
import type { NeedsItem, RunState, RunSummary } from './api';
import { RUN_STATE, isFinished } from './words';
import { runHref } from '../store/route';

export type Plan = 'none' | 'toast' | 'system';

export interface Where {
  /** The page is visible (document.visibilityState). */
  visible: boolean;
  /** You are on this item's run page. */
  onThatRun: boolean;
  /** Notification.permission, or 'unsupported'. */
  permission: NotificationPermission | 'unsupported';
}

export function notifyPlan(item: Pick<NeedsItem, 'answered' | 'expired'>, where: Where): Plan {
  if (item.answered || item.expired) return 'none';
  if (where.visible) return where.onThatRun ? 'none' : 'toast';
  if (where.permission === 'granted') return 'system';
  // Hidden with no permission: the toast waits on the page (and the sidebar badge counts it).
  return 'toast';
}

/** A run that just ended: a passive toast, only when you are not on it. */
export function endPlan(state: RunState, where: Pick<Where, 'onThatRun'>): Plan {
  return isFinished(state) && !where.onThatRun ? 'toast' : 'none';
}

export const needsText = (workflow: string, question: string): string => `${workflow} needs you: ${question.split('\n')[0]!.slice(0, 140)}`;
export const endText = (r: Pick<RunSummary, 'workflow' | 'folderName' | 'state'>): string => `${r.workflow} · ${r.folderName}: ${RUN_STATE[r.state].word}`;

/** Where "Open" goes: the run's page in the run's own project (design-2 §2); a run from before
 *  projects, or of a project this browser does not have, opens in the open project. */
export const openHref = (r: Pick<RunSummary, 'rid' | 'project'>, has: (project: string) => boolean = () => true, item?: string): string => runHref(r.rid, r.project && has(r.project) ? r.project : undefined, item);

/* ───────── side effects ───────── */

export interface NotifierDeps {
  where: (rid: string) => Where;
  toast: (text: string, open?: () => void) => void;
  /** Opens the run's page, in the run's project (`project` absent: a run from before projects), at `item` when given. */
  open: (rid: string, project?: string, item?: string) => void;
  /** The run's items (fetched when its open count goes up). */
  items: (rid: string) => Promise<NeedsItem[]>;
  /** Shows a system notification; returns a closer. */
  system?: (title: string, body: string, tag: string, onClick: () => void) => (() => void) | undefined;
}

export interface Notifier {
  /** A summary arrived: `prev` is what the store held for the run before (undefined: a new run). */
  summary: (prev: RunSummary | undefined, next: RunSummary) => Promise<void>;
  /** Items you just saw (the run page loaded them): not news any more; answered ones close. */
  seen: (items: NeedsItem[]) => void;
  /** The page became visible: system notifications close. */
  visible: () => void;
}

export function createNotifier(deps: NotifierDeps): Notifier {
  const known = new Set<string>();
  const shown = new Map<string, () => void>();
  const closeOne = (id: string) => {
    shown.get(id)?.();
    shown.delete(id);
  };
  return {
    async summary(prev, next) {
      const where = deps.where(next.rid);
      if (prev && prev.state !== next.state && endPlan(next.state, where) === 'toast') deps.toast(endText(next), () => deps.open(next.rid, next.project));
      if (next.open <= (prev?.open ?? 0) && shown.size === 0) return;
      let items: NeedsItem[];
      try {
        items = await deps.items(next.rid);
      } catch {
        return;
      }
      for (const it of items) {
        if (it.answered || it.expired) {
          closeOne(it.id);
          known.add(it.id);
          continue;
        }
        if (known.has(it.id)) continue;
        known.add(it.id);
        const plan = notifyPlan(it, deps.where(next.rid));
        if (plan === 'toast') deps.toast(needsText(next.workflow, it.question), () => deps.open(next.rid, next.project, it.id));
        else if (plan === 'system' && deps.system) {
          const close = deps.system('Run needs you', it.question, it.id, () => deps.open(next.rid, next.project, it.id));
          if (close) shown.set(it.id, close);
        }
      }
    },
    seen(items) {
      for (const it of items) {
        known.add(it.id);
        if (it.answered || it.expired) closeOne(it.id);
      }
    },
    visible() {
      for (const id of [...shown.keys()]) closeOne(id);
    },
  };
}

/** The browser's Notification, when there is one. */
export const notificationPermission = (): Where['permission'] => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

/** A system notification; a click focuses the tab and opens the run. */
export function systemNotify(title: string, body: string, tag: string, onClick: () => void): (() => void) | undefined {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return undefined;
  const n = new Notification(title, { body, tag });
  n.onclick = () => {
    window.focus();
    onClick();
    n.close();
  };
  return () => n.close();
}

/** Asks once, from a click (never on load, never again after a denial). */
export async function askPermission(): Promise<Where['permission']> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  return Notification.requestPermission();
}
