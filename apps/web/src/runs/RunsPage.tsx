/**
 * Runs (`#/p/<project>/runs`, design §4 and design-2 §2): this project's runs, the ones that need
 * you first. A row is the state (glyph + word), the workflow · folder, one line (the question, else
 * the current step or the outcome) and when it started and for how long. A row opens the run.
 * Run in the header starts one: pick the workflow (the last one run first), then the repo in the
 * dialog, which starts on the repo it last ran in. The page never lists workflow × repo pairs, so it
 * keeps its size however many there are (GitHub Actions, CircleCI, Buildkite: one launch action,
 * the target picked inside it). Runs from
 * before runs belonged to a project show in every project, folded apart.
 *
 * History (docs/runs-history.md): a run is named by its title (its input's first line) and
 * "Feature #12"; the list is grouped by day; one search box (words, `is:` `workflow:` `repo:`
 * `branch:`) asks the server, which also looks in inputs, answers and transcripts and says where a
 * word matched. Each row's ⋯ restarts or deletes the run.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, EmptyState, Fold, Menu, PageHead, Segmented } from '../ui';
import { Icon } from '../ui/Icon';
import { runHref } from '../store/route';
import { useProjects } from '../store/projects';
import { workflowLists } from '../shell/wfTree';
import type { Slug } from '@flowbench/schema';
import { searchRuns, type NeedsItem, type RunState, type RunSummary } from './api';
import { composeQuery, dayGroups, rowTitle, runName, STATE_FILTERS } from './history';
import { DeleteDialog, RestartDialog } from './RunActions';
import { RunDialog, runBlocker } from './RunDialog';
import { useVersions } from '../store/versions';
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
  if (r.note && !r.restartedAs) return r.note; // "Restarted from scratch as …": the row links it already
  if (r.state === 'running' || r.state === 'stopped') return r.current ? `At ${r.current}` : '';
  return '';
}

type RowAct = { kind: 'restart' | 'delete'; run: RunSummary };

function RunRow({ r, items, now, byRid, onAct }: { r: RunSummary; items: NeedsItem[] | undefined; now: number; byRid: Map<string, RunSummary>; onAct: (a: RowAct) => void }) {
  const w = RUN_STATE[r.state];
  const line = r.match ? undefined : rowLine(r, items);
  const ref = (rid: string | undefined) => (rid ? byRid.get(rid) : undefined);
  const of = ref(r.restartOf);
  const as = ref(r.restartedAs);
  return (
    <li className="fb-runli">
      <a className={`fb-runrow is-${r.state}`} href={runHref(r.rid, r.project)}>
        <Badge tone={w.tone} icon={w.icon} className="x-st">
          {w.word}
        </Badge>
        <span className="x-main">
          <span className="x-t">{rowTitle(r)}</span>
          <span className="x-sub">
            {r.title ? <span>{runName(r)}</span> : null}
            <span>{r.folderName}</span>
            {r.restartOf ? <span>Restart of {of?.n ? `#${of.n}` : 'an earlier run'}</span> : null}
            {as ? <span>Restarted as #{as.n}</span> : null}
          </span>
          {r.match ? (
            <span className="x-line x-match">
              <span className="x-where">{r.match.where}</span> {r.match.text}
            </span>
          ) : line ? (
            <span className="x-line">{line}</span>
          ) : null}
        </span>
        <span className="x-time">
          <span>{clock(r.startedAt, now)}</span>
          <span className="x-d">{between(r.startedAt, r.endedAt, now)}</span>
        </span>
      </a>
      <Menu
        label={`More for ${runName(r)}`}
        className="x-more"
        items={[
          { label: 'Restart from scratch…', run: () => onAct({ kind: 'restart', run: r }) },
          { label: 'Delete…', danger: true, run: () => onAct({ kind: 'delete', run: r }) },
        ]}
      />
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

function RunList({ rows, items, now, label, byRid, onAct }: { rows: RunSummary[]; items: Record<string, NeedsItem[]>; now: number; label: string; byRid: Map<string, RunSummary>; onAct: (a: RowAct) => void }) {
  return (
    <ul className="fb-runlist" aria-label={label}>
      {rows.map((r) => (
        <RunRow key={r.rid} r={r} items={items[r.rid]} now={now} byRid={byRid} onAct={onAct} />
      ))}
    </ul>
  );
}

/** The runs that need you first, then the rest grouped by the day they started. */
function History({ rows, items, now, byRid, onAct }: { rows: RunSummary[]; items: Record<string, NeedsItem[]>; now: number; byRid: Map<string, RunSummary>; onAct: (a: RowAct) => void }) {
  const needs = rows.filter((r) => r.open > 0 || r.state === 'needs-you');
  const rest = rows.filter((r) => !needs.includes(r));
  const groups = [...(needs.length ? [{ label: 'Needs you', rows: listOrder(needs) }] : []), ...dayGroups(rest, now)];
  return (
    <div className="fb-rhist">
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h2 className="x-day">{g.label}</h2>
          <RunList rows={g.rows} items={items} now={now} label={g.label} byRid={byRid} onAct={onAct} />
        </section>
      ))}
    </div>
  );
}

/** The search box: words go to the server after a short pause; Escape clears it. */
function useSearch(project: string | undefined, q: string, runs: RunSummary[]): { found?: RunSummary[]; error?: string } {
  const [res, setRes] = useState<{ q: string; found?: RunSummary[]; error?: string }>({ q: '' });
  const seq = useRef(0);
  useEffect(() => {
    if (!q) return setRes({ q: '' });
    const n = ++seq.current;
    const h = setTimeout(() => {
      searchRuns(project, q).then(
        (found) => n === seq.current && setRes({ q, found }),
        (e: Error) => n === seq.current && setRes({ q, error: e.message }),
      );
    }, 200);
    return () => clearTimeout(h);
    // runs: a run that changed state may now match, or no longer
  }, [project, q, runs]);
  return res.q === q ? res : {};
}

/** The workflows Run can start (a Trigger with a command), the ones you ran most recently first. */
export function launchOrder<W extends { id: string }>(started: W[], runs: RunSummary[]): W[] {
  const last = new Map<string, string>();
  for (const r of runs) {
    const id = r.workflowId || r.workflow;
    if ((last.get(id) ?? '') < r.startedAt) last.set(id, r.startedAt);
  }
  return started
    .map((w, i) => ({ w, i, t: last.get(w.id) ?? '' }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : a.t < b.t ? 1 : -1))
    .map((x) => x.w);
}

/** The repo you last ran a workflow in: the dialog starts on it (else on the project's recent one). */
export const lastFolder = (runs: RunSummary[], workflow: string): string | undefined =>
  runs.filter((r) => (r.workflowId || r.workflow) === workflow).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]?.folder;

/**
 * Run, in the Runs page's header: the one way to start a run here (GitHub Actions' "Run workflow",
 * CircleCI's "Trigger pipeline"). It never lists workflow × repo pairs: the workflow is picked from
 * a menu (the last one run first; none when there is only one) and the repo in the dialog, which
 * starts on the repo that workflow last ran in.
 */
function RunsRun({ runs }: { runs: RunSummary[] }) {
  const v = useVersions()[0];
  const offline = useRuns((s) => s.offline);
  const [open, setOpen] = useState<string | undefined>();
  const started = v ? launchOrder(workflowLists(v.doc).started.filter((w) => w.commands.length), runs) : [];
  const why = (id: string) => runBlocker({ offline, version: v, workflow: id as Slug });
  const go = started.filter((w) => !why(w.id));
  const dialog = open && v ? <RunDialog version={v} workflow={open as Slug} folder={lastFolder(runs, open)} onClose={() => setOpen(undefined)} /> : null;
  if (!go.length) {
    const title = started.length ? why(started[0]!.id) : v ? 'Add a Trigger to a workflow to run it' : 'Save a version to run it';
    return <Button kind="primary" disabled title={title}>Run</Button>;
  }
  if (started.length === 1)
    return (
      <>
        <Button kind="primary" title={started[0]!.commands[0]} onClick={() => setOpen(started[0]!.id)}>Run</Button>
        {dialog}
      </>
    );
  return (
    <>
      <Menu
        label="Run a workflow"
        kind="primary"
        align="end"
        items={started.map((w) => {
          const b = why(w.id);
          return { label: w.name, title: b ?? w.commands.join(' · '), disabled: !!b, run: () => setOpen(w.id) };
        })}
      >
        Run
      </Menu>
      {dialog}
    </>
  );
}

export function RunsPage() {
  const runs = useRuns((s) => s.runs);
  const loaded = useRuns((s) => s.loaded);
  const error = useRuns((s) => s.error);
  const items = useRuns((s) => s.items);
  const project = useProjects((r) => r.current);
  const [perm, setPerm] = useState(notificationPermission);
  const [wf, setWf] = useState(ALL);
  const [text, setText] = useState('');
  const [state, setState] = useState<'' | RunState>('');
  const [act, setAct] = useState<RowAct | undefined>();
  const now = useNow(30000);
  useEffect(() => {
    void loadRuns();
  }, []);
  const { mine, before } = useMemo(() => projectRuns(runs, project), [runs, project]);
  const byRid = useMemo(() => new Map(runs.map((r) => [r.rid, r])), [runs]);
  const wfs = workflowsOf(mine);
  const q = composeQuery(text, state);
  const search = useSearch(project, q, runs);
  const inWf = (r: RunSummary) => wf === ALL || (r.workflowId || r.workflow) === wf;
  const found = search.found?.filter((r) => (r.project === project || !r.project) && inWf(r));
  const shown = (found ?? mine).filter(inWf);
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
            <RunsRun runs={mine} />
          </>
        }
      />
      {mine.length || q ? (
        <div className="fb-rfind" role="search">
          <label className="x-box">
            <Icon name="search" size={16} />
            <span className="sr">Search runs</span>
            <input
              type="search"
              className="x-in"
              value={text}
              placeholder="Search titles, inputs, answers, transcripts"
              title="Words, or is:failed  workflow:<name>  repo:<folder>  branch:<name>"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setText('')}
            />
          </label>
          {wfs.length > 1 ? (
            <select className="fb-input x-wf" aria-label="Workflow" value={wf} onChange={(e) => setWf(e.target.value)}>
              <option value={ALL}>All workflows</option>
              {wfs.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
          ) : null}
          <Segmented label="State" small value={state} options={STATE_FILTERS} onChange={setState} />
        </div>
      ) : null}
      {error && !runs.length ? (
        <EmptyState icon="error">{error}</EmptyState>
      ) : !loaded ? null : !mine.length && !q ? (
        <EmptyState icon="runs">No runs yet. Press Run to start one.</EmptyState>
      ) : search.error ? (
        <EmptyState inline icon="error">{search.error}</EmptyState>
      ) : q && !found ? null : q && !shown.length ? (
        <EmptyState inline icon="search" action={<Button kind="quiet" onClick={() => (setText(''), setState(''))}>Clear the search</Button>}>
          No run matches.
        </EmptyState>
      ) : (
        <>
          {q ? <p className="fb-rcount" aria-live="polite">{shown.length === 1 ? '1 run' : `${shown.length} runs`}</p> : null}
          <History rows={shown} items={items} now={now} byRid={byRid} onAct={setAct} />
        </>
      )}
      {loaded && before.length && !q ? (
        <Fold title="Started before runs belonged to a project" meta={String(before.length)}>
          <RunList rows={listOrder(before)} items={items} now={now} label="Runs started before runs belonged to a project" byRid={byRid} onAct={setAct} />
        </Fold>
      ) : null}
      {act?.kind === 'restart' ? <RestartDialog run={act.run} onClose={() => setAct(undefined)} /> : null}
      {act?.kind === 'delete' ? <DeleteDialog run={act.run} onClose={() => setAct(undefined)} /> : null}
    </div>
  );
}
