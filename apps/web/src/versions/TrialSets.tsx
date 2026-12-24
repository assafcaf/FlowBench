/**
 * ADR-0069: the sets of trials of a version, from the person's runs. Each set says how many of its
 * runs ended done, how many otherwise, how many still run, and what a run spent (least, median,
 * most). "Record as a result" is the person's click once every run is through: they name the task
 * and may change the successes before it is recorded (ADR-0064). FlowBench never records one itself.
 */
import { useState } from 'react';
import { useRuns } from '../runs/store';
import { runHref } from '../store/route';
import { recordResult, useProjects } from '../store/projects';
import { Button, Field, Stepper, TextInput } from '../ui/controls';
import { RUN_STATE } from '../runs/words';
import { resultOf, trialSets, trialWords, type TrialSet } from './trials';

/** The idempotency key of a set's result: the Registry records a set once, whoever clicks again. */
export const recordKey = (set: string): string => `trial-result:${set}`;

const tokens = (n: number): string => `${n.toLocaleString('en')} tokens`;
const plural = (n: number, w: string): string => `${String(n)} ${w}${n === 1 ? '' : 's'}`;

/** "3 done · 1 ended otherwise · 1 not through yet", leaving out what is none. */
export function setWords(s: TrialSet): string {
  const out = [`${String(s.done)} done`];
  if (s.other) out.push(`${String(s.other)} ended otherwise`);
  if (s.running) out.push(`${String(s.running)} not through yet`);
  if (s.runs.length < s.of) out.push(`${plural(s.of - s.runs.length, 'run')} deleted`);
  return out.join(' · ');
}

export function TrialSets({ n, workflow }: { n: number; workflow: string }) {
  const project = useProjects((x) => x.current);
  const runs = useRuns((s) => s.runs);
  return <TrialSetsView sets={trialSets(runs, project, n)} project={project} n={n} workflow={workflow} />;
}

export function TrialSetsView({ sets, project, n, workflow }: { sets: TrialSet[]; project: string; n: number; workflow: string }) {
  if (!sets.length) return null;
  return (
    <section aria-labelledby="h-trials" className="fb-vresults fb-trials">
      <div className="x-sh">
        <h3 id="h-trials">Trials</h3>
      </div>
      <ul className="x-sets">
        {sets.map((s) => (
          <TrialSetRow key={s.set} s={s} project={project} n={n} workflow={workflow} />
        ))}
      </ul>
    </section>
  );
}

function TrialSetRow({ s, project, n, workflow }: { s: TrialSet; project: string; n: number; workflow: string }) {
  const [form, setForm] = useState(false);
  const [task, setTask] = useState(workflow);
  const [wins, setWins] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const successes = wins ?? s.done;
  const record = async () => {
    setBusy(true);
    try {
      // the link is this page, which lists the set (a Registry link is http or https only); one key per set, so a set is recorded once
      const here = window.location.href;
      await recordResult(resultOf(s, project, n, task, successes, /^https?:/.test(here) ? here : undefined), recordKey(s.set));
      setSaid(`Recorded: ${String(successes)} of ${plural(s.of, 'trial')} succeeded at "${task.trim()}".`);
      setForm(false);
    } catch (e) {
      setSaid(`The result was not recorded. ${e instanceof Error ? e.message : ''}`.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="x-set" data-set={s.set}>
      <div className="x-head">
        <strong>Set of {plural(s.of, 'trial')}</strong>
        <span className="x-quiet">{setWords(s)}</span>
        {said === undefined ? (
          <Button kind="quiet" size="md" disabled={!s.through} title={s.through ? 'Record this set as a result of this version' : 'Wait until every run of the set is through'} aria-expanded={form} onClick={() => setForm((x) => !x)}>
            Record as a result
          </Button>
        ) : null}
      </div>
      {s.spent ? (
        <p className="x-quiet x-spent">
          A run spent {tokens(s.spent.least)} at least, {tokens(s.spent.median)} in the middle, {tokens(s.spent.most)} at most.
        </p>
      ) : null}
      <ul className="x-runs">
        {s.runs.map((r) => (
          <li key={r.rid}>
            <a className="fb-link" href={runHref(r.rid, project)}>
              {r.trial ? trialWords(r.trial) : r.rid}
            </a>{' '}
            <span className="x-quiet">{RUN_STATE[r.state].word}</span>
          </li>
        ))}
      </ul>
      {form ? (
        <div className="x-record" role="group" aria-label="Record as a result">
          <Field label="Task">
            <TextInput value={task} onChange={setTask} ariaLabel="Task" hint="What the runs tried to do: results of one task are compared across versions." />
          </Field>
          <Field label="Succeeded">
            <Stepper ariaLabel="Succeeded" min={0} max={s.of} value={successes} hint={`Of ${plural(s.of, 'trial')}. The runs that ended done, unless you say otherwise. A stopped run counts as not done, even if it is resumed later.`} onChange={(v) => setWins(v ?? 0)} />
          </Field>
          <Button kind="primary" size="md" disabled={busy || !task.trim()} onClick={() => void record()}>
            Record
          </Button>
        </div>
      ) : null}
      {said !== undefined ? <p className="x-lead">{said}</p> : null}
    </li>
  );
}
