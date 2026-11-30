/**
 * Runs (`#/p/<project>/runs`, design §4 and design-2 §2): this project's runs, the ones that need
 * you first. A row is the state (glyph + word), the workflow · folder, one line (the question, else
 * the current step or the outcome) and when it started and for how long. A row opens the run.
 * Runs start from their workflow (Run in its header), so the list has no start button. Runs from
 * before runs belonged to a project show in every project, folded apart.
 */
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, EmptyState, Fold, PageHead, Segmented } from '../ui';
import { runHref, workflowHref } from '../store/route';
import { useEditor } from '../store/editor';
import { useProjects } from '../store/projects';
import { workflowLists } from '../shell/wfTree';
import type { NeedsItem, RunSummary } from './api';
import { askPermission, notificationPermission } from './notify';
import { listOrder, loadRuns, projectRuns, useRuns } from './store';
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
      <a className={`fb-runrow is-${r.state}`} href={runHref(r.rid, r.project)}>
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

/** The workflows the runs belong to, in the order first seen (the filter shows only with two or more). */
export function workflowsOf(runs: RunSummary[]): Array<{ id: string; name: string }> {
  const seen = new Map<string, string>();
  for (const r of runs) {
    const id = r.workflowId || r.workflow;
    if (!seen.has(id)) seen.set(id, r.workflow);
  }
  return [...seen].map(([id, name]) => ({ id, name }));
}

const ALL = '*';

function RunList({ rows, items, now, label }: { rows: RunSummary[]; items: Record<string, NeedsItem[]>; now: number; label: string }) {
  return (
    <ul className="fb-runlist" aria-label={label}>
      {rows.map((r) => (
        <RunRow key={r.rid} r={r} items={items[r.rid]} now={now} />
      ))}
    </ul>
  );
}

export function RunsPage() {
  const runs = useRuns((s) => s.runs);
  const loaded = useRuns((s) => s.loaded);
  const error = useRuns((s) => s.error);
  const items = useRuns((s) => s.items);
  const project = useProjects((r) => r.current);
  const doc = useEditor((s) => (s.draft ? s.draft.base : s.doc));
  const [perm, setPerm] = useState(notificationPermission);
  const [wf, setWf] = useState(ALL);
  const now = useNow(30000);
  useEffect(() => {
    void loadRuns();
  }, []);
  const { mine, before } = useMemo(() => projectRuns(runs, project), [runs, project]);
  const wfs = workflowsOf(mine);
  const shown = listOrder(wf === ALL ? mine : mine.filter((r) => (r.workflowId || r.workflow) === wf));
  // The empty state's one way on: the first workflow that has a command to run.
  const first = workflowLists(doc).started.find((w) => w.commands.length);
  return (
    <div className="fb-mount fb-runs">
      <PageHead
        actions={
          <>
            {wfs.length > 1 ? <Segmented label="Workflow" value={wf} options={[{ value: ALL, label: 'All' }, ...wfs.map((w) => ({ value: w.id, label: w.name }))]} onChange={setWf} /> : null}
            {perm === 'default' ? (
              <Button kind="quiet" onClick={() => void askPermission().then(setPerm)}>
                Notify me when a run needs you
              </Button>
            ) : null}
          </>
        }
      />
      {error && !runs.length ? (
        <EmptyState icon="error">{error}</EmptyState>
      ) : !loaded ? null : !mine.length ? (
        <EmptyState icon="runs" action={first ? <a className="fb-link" href={workflowHref(first.id)}>Open {first.name}</a> : undefined}>
          No runs yet. Open a workflow and press Run.
        </EmptyState>
      ) : (
        <RunList rows={shown} items={items} now={now} label="Runs" />
      )}
      {loaded && before.length ? (
        <Fold title="Started before runs belonged to a project" meta={String(before.length)}>
          <RunList rows={listOrder(before)} items={items} now={now} label="Runs started before runs belonged to a project" />
        </Fold>
      ) : null}
    </div>
  );
}
