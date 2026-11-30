/**
 * Continue a run on a newer version (docs/runs-update.md). A run keeps the version it started with
 * (Temporal "pinned", Airflow 3); when the workflow changes under it, the run page offers the
 * newer version, and this dialog shows what carries over before anything happens (Camunda's
 * migration plan): each step of the run as it stands under the new version, kept, to run again
 * (with why), new, or gone, and where the new run picks up. Continuing starts a linked run on a
 * new branch with the old run's work (Temporal's upgrade on continue-as-new); the old run stays as
 * it is and can still resume on its own version.
 */
import { useEffect, useRef, useState } from 'react';
import type { WorkflowFile } from '@flowbench/schema';
import { Button, Fold } from '../ui/controls';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { runHref } from '../store/route';
import { editor } from '../store/editor';
import { Dialog } from './FileViewer';
import { launch, planLaunch, RunsError, type CarryRow, type LaunchPlan, type LaunchStep, type RunSummary } from './api';
import { Confirm, StageRow, liveSteps, settingsMissing } from './RunDialog';
import { runName } from './history';
import { loadRuns, useRuns } from './store';
import { isFinished } from './words';
import './launch.css';

/** The newer saved version a run can continue on, or nothing (pure). */
export function updateOffer(run: Pick<RunSummary, 'project' | 'version' | 'workflowId' | 'state' | 'continuedAs'>, latest: { n: number; doc: WorkflowFile } | undefined, project: string): { n: number; doc: WorkflowFile } | undefined {
  if (!latest || run.version === undefined || !run.project || run.project !== project) return undefined;
  if (latest.n <= run.version || isFinished(run.state) || run.continuedAs) return undefined;
  if (!latest.doc.workflows.some((w) => w.id === run.workflowId)) return undefined;
  return latest;
}

export const FATE: Record<CarryRow['fate'], { icon: IconName; word: string }> = {
  keep: { icon: 'check', word: 'Kept' },
  again: { icon: 'retry', word: 'Runs again' },
  new: { icon: 'add', word: 'New' },
  gone: { icon: 'minus', word: 'Removed' },
  todo: { icon: 'todo', word: 'To do' },
};

/** The rows worth a line: what changes for the run. Steps still to do that nothing touched fold into a count (pure). */
export function carryLines(rows: CarryRow[]): { shown: CarryRow[]; todo: number } {
  const shown = rows.filter((r) => r.fate !== 'todo' || r.why || r.forced);
  return { shown, todo: rows.length - shown.length };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function UpdateDialog({ run, to, onClose }: { run: RunSummary; to: { n: number; doc: WorkflowFile }; onClose: () => void }) {
  const [plan, setPlan] = useState<LaunchPlan | undefined>();
  const [force, setForce] = useState<string[]>([]);
  const [phase, setPhase] = useState<'plan' | 'launching' | 'failed'>('plan');
  const [failed, setFailed] = useState<LaunchStep[] | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const heard = useRuns((s) => (plan ? s.launches[plan.token] : undefined));
  const asked = useRef(0);

  const look = async (keep: string[]) => {
    const n = ++asked.current;
    setNote(undefined);
    try {
      const p = await planLaunch({ project: run.project!, workflow: run.workflowId, version: to.n, doc: to.doc, folder: run.folder, continues: run.rid, ...(keep.length ? { force: keep } : {}) });
      if (n === asked.current) {
        setPlan(p);
        setPhase('plan');
      }
    } catch (e) {
      if (n === asked.current) setNote(e instanceof RunsError ? e.message : 'Could not compare the versions.');
    }
  };
  useEffect(() => {
    void look(force);
    // a new choice of steps to keep: a new plan
  }, [force.join(' ')]);

  const u = plan?.update;
  const unset = settingsMissing(plan, settings);
  const go = async () => {
    if (!plan || !plan.ok || phase === 'failed') return void look(force);
    if (unset.length) return setNote(`Fill in ${unset.join(', ')} first.`);
    setPhase('launching');
    try {
      const given = Object.fromEntries((plan.settings ?? []).map((x) => [x.name, (settings[x.name] ?? '').trim()]));
      const a = await launch({ token: plan.token, inputs: {}, ...(plan.settings?.length ? { settings: given } : {}) });
      if (a.ok) {
        void loadRuns();
        onClose();
        editor().getState().toast(`Continued on v${to.n}. ${runName(run)} stays as it was.`);
        location.hash = runHref(a.rid, run.project);
        return;
      }
      if (a.plan) {
        setPlan(a.plan);
        setPhase('plan');
        setNote(a.error);
        return;
      }
      setFailed(a.steps);
      setNote(a.steps?.some((s) => s.state === 'failed') ? undefined : a.error);
      setPhase('failed');
    } catch (e) {
      setNote(e instanceof RunsError ? e.message : 'The run did not continue.');
      setPhase('failed');
    }
  };

  const steps = !plan ? [] : phase === 'launching' ? liveSteps(plan.steps, heard) : phase === 'failed' ? (failed ?? plan.steps) : plan.steps;
  const { shown, todo } = carryLines(u?.rows ?? []);
  const toggle = (key: string) => setForce((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key].sort()));
  const name = runName(run);

  return (
    <Dialog
      title={
        <>
          Continue on v{to.n}
          <span className="x-sub">
            {name} · v{run.version} <Icon name="arrow" size={14} /> v{to.n}
          </span>
        </>
      }
      onClose={onClose}
      className="fb-launch fb-update"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={!plan || phase === 'launching' || (!!u?.blocked && phase !== 'failed')} onClick={() => void go()}>
            {phase === 'failed' ? 'Look again' : `Continue on v${to.n}`}
          </Button>
        </>
      }
    >
      <p className="x-quiet">
        A new run picks up where this one stopped, with v{to.n}'s steps and the work this one has committed. This run stays as it is: you can still resume it on v{run.version}.
      </p>
      {!plan && !note ? <p className="x-quiet">Comparing v{run.version} with v{to.n}…</p> : null}
      {u?.blocked ? (
        <p className="x-err" role="alert">
          <Icon name="warn" size={14} /> {u.blocked}
        </p>
      ) : null}
      {u && !u.blocked ? (
        <section className="x-carry" aria-label="What carries over">
          <p className="x-lead">
            {u.startsAt ? (
              <>
                Picks up at <strong>{u.startsAt}</strong>
              </>
            ) : (
              'Nothing left to do'
            )}
            <span className="x-quiet"> · {u.carried ? `${plural(u.carried, 'finished step')} carried over` : 'nothing carries over'}</span>
          </p>
          <ol className="x-steps">
            {shown.map((r) => {
              const f = FATE[r.fate];
              const kept = !!r.forced;
              return (
                <li key={r.key} className={`x-cstep is-${r.fate}`} style={{ paddingLeft: `calc(${r.depth} * var(--sp-4))` }}>
                  <Icon name={f.icon} size={14} className="x-g" />
                  <span className="x-n">{r.name}</span>
                  <span className="x-w">
                    {kept ? (r.fate === 'todo' ? 'To do · its finished work kept, though it changed' : 'Kept, though it changed') : r.fate === 'todo' ? `To do · ${r.why}` : r.why && r.fate === 'again' ? `${f.word} · ${r.why}` : f.word}
                  </span>
                  {r.own || kept ? (
                    <label className="x-keep" title="Keep its finished work: the change does not affect what it already did">
                      <input type="checkbox" checked={force.includes(r.key)} disabled={phase === 'launching'} onChange={() => toggle(r.key)} /> Keep
                    </label>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {todo ? <p className="x-quiet x-cap">and {plural(todo, 'step')} still to do, as before</p> : null}
          {u.dirty ? (
            <p className="x-quiet x-cap">
              <Icon name="warn" size={14} /> {plural(u.dirty, 'uncommitted change')} in this run's worktree {u.dirty === 1 ? 'stays' : 'stay'} there; only committed work comes along.
            </p>
          ) : null}
        </section>
      ) : null}
      {plan?.settings?.length && !u?.blocked ? (
        <fieldset className="x-settings" disabled={phase === 'launching'}>
          <legend className="x-l">Repo settings</legend>
          {plan.settings.map((x) => (
            <label key={x.name} className="x-set">
              <span className="x-k">{x.name}</span>
              {x.description ? <span className="x-quiet x-cap">{x.description}</span> : null}
              <input className="fb-input" spellCheck={false} value={settings[x.name] ?? ''} onChange={(e) => setSettings({ ...settings, [x.name]: e.target.value })} />
            </label>
          ))}
        </fieldset>
      ) : null}
      {plan && !u?.blocked && phase === 'plan' ? (
        <Fold title={`How: dress ${plan.folderName} with v${to.n}, then start the new run`}>
          <ol className="x-stages">
            {steps.map((s) => (
              <StageRow key={s.stage} s={s} />
            ))}
          </ol>
          {plan.ok && (plan.files.length > 0 || plan.commit) ? <Confirm plan={plan} /> : null}
        </Fold>
      ) : null}
      {plan && phase !== 'plan' ? (
        <section className="x-plan" aria-label="Progress" aria-busy={phase === 'launching'}>
          <ol className="x-stages">
            {steps.map((s) => (
              <StageRow key={s.stage} s={s} />
            ))}
          </ol>
        </section>
      ) : null}
      {note ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {note}
        </p>
      ) : null}
    </Dialog>
  );
}
