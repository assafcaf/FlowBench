/**
 * Results on a version (ADR-0064, FLOW-167; LangSmith and Braintrust experiments, promptfoo's per
 * test rows): each task's success rate with its 95% interval, trials and cost per trial. Compared
 * with another version, a task is called better or worse only when the two intervals do not
 * overlap; otherwise it says they may not differ. The numbers are the Registry's (`result.summary`).
 */
import { useProjects } from '../store/projects';
import { retryResults, useResults, type ResultSummary, type ResultsEntry } from '../store/results';
import { Button } from '../ui/controls';
import type { SavedVersion } from '../store/persist';
import { Icon } from '../ui/Icon';
import { versionWord } from '../ui/stateWords';

type Totals = ResultSummary['tasks'][number];
type Rate = Pick<Totals, 'rate' | 'low' | 'high' | 'trials'>;

const pct = (x: number): string => `${String(Math.round(x * 100))}%`;
const plural = (n: number, w: string): string => `${n.toLocaleString('en')} ${w}${n === 1 ? '' : 's'}`;

/** Spoken and shown: "74%, 95% interval 61–84%, over 40 trials". */
export const rateWords = (r: Rate): string => `${pct(r.rate)}, 95% interval ${pct(r.low)}–${pct(r.high)}, over ${plural(r.trials, 'trial')}`;

/** A rate on a 0–100% track: the interval as a band, the rate as a tick. */
export function RateBar({ r, trials = false }: { r: Rate; trials?: boolean }) {
  return (
    <span className="fb-rate" role="img" aria-label={rateWords(r)} title={rateWords(r)}>
      <span className="x-track" data-label>
        <span className="x-band" style={{ left: pct(r.low), width: pct(r.high - r.low) }} />
        <span className="x-tick" style={{ left: pct(r.rate) }} />
      </span>
      <span className="x-num">{pct(r.rate)}</span>
      <span className="x-ci">
        {pct(r.low)}–{pct(r.high)}
      </span>
      {trials ? <span className="x-ci">· {plural(r.trials, 'trial')}</span> : null}
    </span>
  );
}

/** Cost per trial, over the trials that reported it. */
function perTrial(t: Pick<Totals, 'tokens' | 'usd'>): string {
  const out: string[] = [];
  if (t.tokens) out.push(`${Math.round(t.tokens.total / t.tokens.trials).toLocaleString('en')} tokens`);
  if (t.usd) out.push(`$${(t.usd.total / t.usd.trials).toFixed(t.usd.total / t.usd.trials < 1 ? 3 : 2)}`);
  return out.length ? `${out.join(' · ')} a trial` : '—';
}

const installedOf = (s: ResultSummary): number => s.tasks.reduce((n, t) => n + t.installed, 0);

/** What an installed harness's results mean (its hash is kept as said, not checked against the build). */
function InstalledNote({ s, on }: { s: ResultSummary; on?: number }) {
  const n = installedOf(s);
  if (!n) return null;
  return (
    <p className="x-lead" data-installed={n}>
      {on === undefined ? '' : `On ${versionWord(on)}, `}
      {n.toLocaleString('en')} of {plural(s.all?.records ?? n, 'result')} ran a harness installed in a repository: FlowBench keeps what they say they ran and could not check it against {on === undefined ? "this version's" : 'its'} build.
    </p>
  );
}

/** Results pool whatever context each names (runner, model…); the Registry can split them, this page does not yet. */
const POOLED = 'Rates pool every runner and model the results name.';

const EMPTY = 'No results yet. They come from runs of this version, in FlowBench or elsewhere, recorded through FlowBench’s MCP server or its Gateway.';

/** One version's results: a row per task, then all tasks. */
export function ResultsView({ s }: { s: ResultSummary }) {
  if (!s.tasks.length) return <p className="x-lead">{EMPTY}</p>;
  return (
    <>
      <table className="fb-results">
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">Success</th>
            <th scope="col">Trials</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {s.tasks.map((t) => (
            <tr key={t.task}>
              <th scope="row">{t.task}</th>
              <td>
                <RateBar r={t} />
              </td>
              <td className="x-n">{t.trials.toLocaleString('en')}</td>
              <td className="x-n">{perTrial(t)}</td>
            </tr>
          ))}
        </tbody>
        {s.all && s.tasks.length > 1 ? (
          <tfoot>
            <tr>
              <th scope="row">All tasks</th>
              <td>
                <RateBar r={s.all} />
              </td>
              <td className="x-n">{s.all.trials.toLocaleString('en')}</td>
              <td className="x-n">{perTrial(s.all)}</td>
            </tr>
          </tfoot>
        ) : null}
      </table>
      <p className="x-lead">{POOLED}</p>
      <InstalledNote s={s} />
    </>
  );
}

export type Call = 'better' | 'worse' | 'unclear' | 'only-new' | 'only-old';

/** How `now` compares with `was`: better or worse only when their 95% intervals do not overlap. */
export function callOf(now: Rate | undefined, was: Rate | undefined): Call {
  if (now === undefined) return 'only-old';
  if (was === undefined) return 'only-new';
  if (now.low > was.high) return 'better';
  if (now.high < was.low) return 'worse';
  return 'unclear';
}

const CALL: Record<Call, { word: (was: number) => string; cls: string; icon: 'check' | 'error' | 'minus' | 'idle' }> = {
  better: { word: () => 'Better', cls: 'is-added', icon: 'check' },
  worse: { word: () => 'Worse', cls: 'is-removed', icon: 'error' },
  unclear: { word: () => 'May not differ', cls: 'is-same', icon: 'minus' },
  'only-new': { word: (was) => `Not run on ${versionWord(was)}`, cls: 'is-same', icon: 'idle' },
  'only-old': { word: () => '', cls: 'is-same', icon: 'idle' },
};
const callWord = (c: Call, n: number, was: number): string => (c === 'only-old' ? `Not run on ${versionWord(n)}` : CALL[c].word(was));

/**
 * Version `n`'s results beside version `was`'s, task by task, on one scale. The all-tasks row is
 * shown but not called: it pools different tasks, weighted by their trials.
 */
export function ResultsCompare({ n, s, was, w }: { n: number; s: ResultSummary; was: number; w: ResultSummary }) {
  if (s.harness === w.harness)
    return (
      <>
        <p className="x-lead" data-same-harness>
          {versionWord(n)} and {versionWord(was)} build the same harness, so they share their results.
        </p>
        <ResultsView s={s} />
      </>
    );
  const tasks = [...new Set([...s.tasks.map((t) => t.task), ...w.tasks.map((t) => t.task)])].sort();
  if (!tasks.length) return <p className="x-lead">No results yet on {versionWord(n)} or {versionWord(was)}. They come from runs, in FlowBench or elsewhere, recorded through FlowBench’s MCP server or its Gateway.</p>;
  const now = new Map(s.tasks.map((t) => [t.task, t]));
  const then = new Map(w.tasks.map((t) => [t.task, t]));
  const cell = (r: Rate | undefined) => (r ? <RateBar r={r} trials /> : <span className="x-none">—</span>);
  return (
    <>
      <table className="fb-results is-compare">
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">{versionWord(was)}</th>
            <th scope="col">{versionWord(n)}</th>
            <th scope="col">Difference</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => {
            const call = callOf(now.get(task), then.get(task));
            const c = CALL[call];
            return (
              <tr key={task} data-call={call}>
                <th scope="row">{task}</th>
                <td>{cell(then.get(task))}</td>
                <td>{cell(now.get(task))}</td>
                <td>
                  <span className={`fb-mark ${c.cls}`}>
                    <Icon name={c.icon} size={14} /> {callWord(call, n, was)}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
        {tasks.length > 1 ? (
          <tfoot>
            <tr data-call="none">
              <th scope="row">All tasks</th>
              <td>{cell(w.all)}</td>
              <td>{cell(s.all)}</td>
              <td className="x-none">Not compared</td>
            </tr>
          </tfoot>
        ) : null}
      </table>
      <p className="x-lead">A task is better or worse only when its two 95% intervals do not overlap; where they overlap, more trials can tell. All tasks is not compared: it pools different tasks, weighted by their trials. {POOLED}</p>
      <InstalledNote s={w} on={was} />
      <InstalledNote s={s} on={n} />
    </>
  );
}

/**
 * Whether a version has a harness pin, so results: it compiled once. One the Registry found it
 * cannot run as kept (`republish`, either reason) keeps the build it had.
 */
export const hasBuild = (v: Pick<SavedVersion, 'verdict' | 'republish'>): boolean => v.verdict.runnable || v.republish !== undefined;

const NEVER = (n: number): string => `${versionWord(n)} never compiled, so nothing ran it and it has no results.`;

/** What stands in for results not read (yet): reading, or a failure with Try again. */
function Waiting({ e, project, n }: { e: ResultsEntry | undefined; project: string; n: number }) {
  if (e?.state === 'failed')
    return (
      <div className="x-lead" role="status" data-results="failed">
        <p>Results of {versionWord(n)} could not be read: {e.message}</p>
        <Button size="md" onClick={() => retryResults(project, n)}>
          Try again
        </Button>
      </div>
    );
  return (
    <p className="x-lead" role="status" data-results="reading">
      Reading results…
    </p>
  );
}

/**
 * The Results section of a version's page: its own, or beside the version it is compared with. A
 * version that never compiled has no harness, so nothing is asked for it.
 */
export function VersionResults(p: Shown) {
  const project = useProjects((x) => x.current);
  const mine = useResults(project, p.runs ? p.n : undefined);
  const theirs = useResults(project, p.was !== undefined && p.wasRuns === true ? p.was : undefined);
  return <ResultsSection {...p} project={project} mine={mine} theirs={theirs} />;
}

interface Shown {
  n: number;
  runs: boolean;
  was?: number | undefined;
  wasRuns?: boolean;
}

/** The section as drawn from what has been read: `mine` is version `n`'s, `theirs` the compared one's. */
export function ResultsSection({ n, runs, was, wasRuns, project, mine, theirs }: Shown & { project: string; mine: ResultsEntry | undefined; theirs: ResultsEntry | undefined }) {
  const other = was !== undefined && wasRuns === true ? was : undefined;
  let body;
  if (!runs) body = <p className="x-lead">{NEVER(n)}</p>;
  else if (mine?.state !== 'ok') body = <Waiting e={mine} project={project} n={n} />;
  else if (other === undefined || theirs?.state === 'failed')
    body = (
      <>
        {was !== undefined && wasRuns !== true ? <p className="x-lead">{NEVER(was)}</p> : null}
        {theirs?.state === 'failed' && other !== undefined ? <Waiting e={theirs} project={project} n={other} /> : null}
        <ResultsView s={mine.summary} />
      </>
    );
  else if (theirs?.state !== 'ok') body = <Waiting e={theirs} project={project} n={other} />;
  else body = <ResultsCompare n={n} s={mine.summary} was={other} w={theirs.summary} />;
  return (
    <section aria-labelledby="h-results" className="fb-vresults">
      <div className="x-sh">
        <h3 id="h-results">Results</h3>
      </div>
      {body}
    </section>
  );
}
