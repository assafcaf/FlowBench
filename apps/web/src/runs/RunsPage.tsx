/**
 * Runs (`#/runs`, design §4): every workflow run on this machine, the ones that need you first.
 * A row is the state (glyph + word), the workflow · folder, one line (the question, else the
 * current step or the outcome) and when it started and for how long. A row opens the run.
 */
import { useEffect, useState } from 'react';
import { Badge, Button, EmptyState, PageHead } from '../ui';
import { runHref } from '../store/route';
import type { NeedsItem, RunSummary } from './api';
import { askPermission, notificationPermission } from './notify';
import { StartDialog } from './StartDialog';
import { listOrder, loadRuns, useRuns } from './store';
import { RUN_STATE, between, clock } from './words';
import './runs.css';

/** "now", ticking every `ms` (durations and "waiting" stay true without a re-fetch). */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [ms]);
  return now;
}

/** The row's one line: what it asks when it needs you, else where it is or how it ended. */
export function rowLine(r: RunSummary, items: NeedsItem[] | undefined): string {
  const q = items?.find((i) => !i.answered && !i.expired);
  if (q) return `${q.step ? `${q.step}: ` : ''}${q.question.split('\n')[0]}`;
  if (r.state === 'needs-you') return r.current ? `${r.current} needs an answer` : 'Needs an answer';
  if (r.note) return r.note;
  if (r.state === 'running' || r.state === 'stopped') return r.current ? `At ${r.current}` : '';
  return '';
}

function RunRow({ r, items, now }: { r: RunSummary; items: NeedsItem[] | undefined; now: number }) {
  const w = RUN_STATE[r.state];
  const line = rowLine(r, items);
  return (
    <li>
      <a className={`fb-runrow is-${r.state}`} href={runHref(r.rid)}>
        <Badge tone={w.tone} icon={w.icon} className="x-st">
          {w.word}
        </Badge>
        <span className="x-main">
          <span className="x-t">
            {r.workflow} <span className="x-f">· {r.folderName}</span>
          </span>
          {line ? <span className="x-line">{line}</span> : null}
        </span>
        <span className="x-time">
          <span>{clock(r.startedAt, now)}</span>
          <span className="x-d">{between(r.startedAt, r.endedAt, now)}</span>
        </span>
      </a>
    </li>
  );
}

export function RunsPage() {
  const runs = useRuns((s) => s.runs);
  const loaded = useRuns((s) => s.loaded);
  const error = useRuns((s) => s.error);
  const items = useRuns((s) => s.items);
  const [starting, setStarting] = useState(false);
  const [perm, setPerm] = useState(notificationPermission);
  const now = useNow(30000);
  useEffect(() => {
    void loadRuns();
  }, []);
  const rows = listOrder(runs);
  return (
    <div className="fb-mount fb-runs">
      <PageHead
        actions={
          <>
            {perm === 'default' ? (
              <Button kind="quiet" onClick={() => void askPermission().then(setPerm)}>
                Notify me when a run needs you
              </Button>
            ) : null}
            <Button kind="primary" onClick={() => setStarting(true)}>
              Start a run
            </Button>
          </>
        }
      />
      {error && !runs.length ? (
        <EmptyState icon="error">{error}</EmptyState>
      ) : !loaded ? null : !rows.length ? (
        <EmptyState icon="runs">No runs yet. Start one in a dressed folder.</EmptyState>
      ) : (
        <ul className="fb-runlist" aria-label="Runs">
          {rows.map((r) => (
            <RunRow key={r.rid} r={r} items={items[r.rid]} now={now} />
          ))}
        </ul>
      )}
      {starting ? <StartDialog onClose={() => setStarting(false)} /> : null}
    </div>
  );
}
