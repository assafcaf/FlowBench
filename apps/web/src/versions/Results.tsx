/**
 * Results on a version (ADR-0064, FLOW-167; LangSmith and Braintrust experiments, promptfoo's per
 * test rows): each task's success rate with its 95% interval, trials and cost per trial. Compared
 * with another version, a task is called better or worse only when the two intervals do not
 * overlap; otherwise it says they may not differ. The numbers are the Registry's (`result.summary`).
 */
import { useProjects } from '../store/projects';
import { useResults, type ResultSummary, type ResultsEntry } from '../store/results';
import { Icon } from '../ui/Icon';
import { versionWord } from '../ui/stateWords';

type Totals = ResultSummary['tasks'][number];
type Rate = Pick<Totals, 'rate' | 'low' | 'high' | 'trials'>;

const pct = (x: number): string => `${String(Math.round(x * 100))}%`;
const plural = (n: number, w: string): string => `${n.toLocaleString('en')} ${w}${n === 1 ? '' : 's'}`;

/** Spoken and shown: "74%, 95% interval 61–84%, over 40 trials". */
export const rateWords = (r: Rate): string => `${pct(r.rate)}, 95% interval ${pct(r.low)}–${pct(r.high)}, over ${plural(r.trials, 'trial')}`;

/** A rate on a 0–100% track: the interval as a band, the rate as a tick. */
export function RateBar({ r }: { r: Rate }) {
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
function InstalledNote({ s }: { s: ResultSummary }) {
  const n = installedOf(s);
  if (!n) return null;
  return (
    <p className="x-lead" data-installed={n}>
      {n.toLocaleString('en')} of {plural(s.all?.records ?? n, 'result')} ran a harness installed in a repository: FlowBench keeps what they say they ran and could not check it against this version's build.
    </p>
  );
}

const EMPTY = 'No results yet. Record them from any run of this version, in FlowBench or elsewhere, with the record_result tool of FlowBench’s MCP server.';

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
  'only-old': { word: () => 'Not run on this version', cls: 'is-same', icon: 'idle' },
};

/** Version `n`'s results beside version `was`'s, task by task, on one scale. */
export function ResultsCompare({ n, s, was, w }: { n: number; s: ResultSummary; was: number; w: ResultSummary }) {
  const tasks = [...new Set([...s.tasks.map((t) => t.task), ...w.tasks.map((t) => t.task)])].sort();
  if (!tasks.length) return <p className="x-lead">No results yet on {versionWord(n)} or {versionWord(was)}. Record them from any run, in FlowBench or elsewhere, with the record_result tool of FlowBench’s MCP server.</p>;
  const now = new Map(s.tasks.map((t) => [t.task, t]));
  const then = new Map(w.tasks.map((t) => [t.task, t]));
  const rows = [...tasks.map((task) => ({ task, a: now.get(task), b: then.get(task), all: false })), ...(tasks.length > 1 ? [{ task: 'All tasks', a: s.all, b: w.all, all: true }] : [])];
  return (
    <>
      {s.harness === w.harness ? (
        <p className="x-lead" data-same-harness>
          {versionWord(n)} and {versionWord(was)} build the same harness, so they share their results.
        </p>
      ) : null}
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
          {rows.map(({ task, a, b, all }) => {
            const c = CALL[callOf(a, b)];
            return (
              <tr key={all ? '' : task} className={all ? 'is-all' : undefined} data-call={callOf(a, b)}>
                <th scope="row">{task}</th>
                <td>{b ? <RateBar r={b} /> : <span className="x-none">—</span>}</td>
                <td>{a ? <RateBar r={a} /> : <span className="x-none">—</span>}</td>
                <td>
                  <span className={`fb-mark ${c.cls}`}>
                    <Icon name={c.icon} size={14} /> {c.word(was)}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="x-lead">Better or worse only when the two 95% intervals do not overlap. Where they overlap, more trials can tell.</p>
      <InstalledNote s={s} />
    </>
  );
}

function said(e: ResultsEntry | undefined): string | undefined {
  if (e === undefined || e.state === 'loading') return 'Reading results…';
  if (e.state === 'failed') return `Results could not be read: ${e.message}`;
  return undefined;
}

/** The Results section of a version's page: its own, or beside the version it is compared with. */
export function VersionResults({ n, was }: { n: number; was?: number | undefined }) {
  const project = useProjects((p) => p.current);
  const mine = useResults(project, n);
  const theirs = useResults(project, was);
  const wait = said(mine) ?? (was === undefined ? undefined : said(theirs));
  return (
    <section aria-labelledby="h-results" className="fb-vresults">
      <div className="x-sh">
        <h3 id="h-results">Results</h3>
      </div>
      {wait !== undefined || mine?.state !== 'ok' ? (
        <p className="x-lead" role="status">
          {wait}
        </p>
      ) : was !== undefined && theirs?.state === 'ok' ? (
        <ResultsCompare n={n} s={mine.summary} was={was} w={theirs.summary} />
      ) : (
        <ResultsView s={mine.summary} />
      )}
    </section>
  );
}
