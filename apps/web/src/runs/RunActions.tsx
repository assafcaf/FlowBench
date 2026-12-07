/**
 * Restart from scratch and Delete (docs/runs-history.md), on the run page and on each row of the
 * Runs list. Restart starts a new linked run with the same inputs; Delete shows what it removes,
 * read from the repo, and leaves the run's branches unless the person ticks the box.
 */
import { useEffect, useState } from 'react';
import { errorText } from '../server/http';
import { useServerAction } from '../server/useServerAction';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { runHref } from '../store/route';
import { editor } from '../store/editor';
import { deleteRun, planDelete, restartRun, type DeletePlan, type RunSummary } from './api';
import { loadRuns } from './store';
import { Dialog } from './FileViewer';
import { branchWord, runName } from './history';
import { isFinished } from './words';
import { usePending } from '../shell/pending';

const toast = (t: string) => editor().getState().toast(t);

/** Restart: one confirm, then the new run opens. */
export function RestartDialog({ run, onClose }: { run: RunSummary; onClose: () => void }) {
  // QA P16-3: while an update waits, a button that starts work says so instead of failing on click
  const waiting = usePending();
  const { busy, err, run: call } = useServerAction();
  const go = () =>
    call(async () => {
      const rid = await restartRun(run.rid);
      onClose();
      toast(`Started again from scratch. ${runName(run)} stays in history.`);
      location.hash = runHref(rid, run.project);
    }, 'The run did not start again.');
  return (
    <Dialog
      title="Restart from scratch?"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={busy || waiting !== undefined} title={waiting} onClick={() => void go()}>
            Restart
          </Button>
        </>
      }
    >
      <p className="x-quiet">
        A new run of {run.workflow}
        {run.version !== undefined ? ` v${run.version}` : ''} in {run.folderName}, the same workflow this run used, with the same input, on a new branch from the base.
        {isFinished(run.state) ? '' : ' This run stops and is marked abandoned.'} It stays in history, linked to the new one.
      </p>
      {err ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {err}
        </p>
      ) : null}
    </Dialog>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Delete: reads the plan, lists what goes, one box for the branches (off), then deletes. */
export function DeleteDialog({ run, onClose, onDeleted }: { run: RunSummary; onClose: () => void; onDeleted?: () => void }) {
  const [plan, setPlan] = useState<DeletePlan | undefined>();
  const [branches, setBranches] = useState(false);
  const { busy, err, setErr, run: call } = useServerAction();
  useEffect(() => {
    planDelete(run.rid).then(setPlan, (e) => setErr(errorText(e, 'Could not read what the run left.')));
  }, [run.rid, setErr]);
  const go = () =>
    call(async () => {
      const r = await deleteRun(run.rid, branches);
      // the list reads again at once, so the run leaves it now
      void loadRuns();
      onClose();
      onDeleted?.();
      toast(r.errors.length ? `Deleted ${runName(run)}. Not removed: ${r.errors.join('; ')}` : `Deleted ${runName(run)}.`);
    }, 'The run was not deleted.');
  const own = plan?.worktrees.find((w) => w.run);
  const agents = plan?.worktrees.filter((w) => !w.run) ?? [];
  const dirty = agents.reduce((n, w) => n + w.dirty, 0);
  const unsafe = plan?.branches.filter((b) => !b.merged && !b.pushed) ?? [];
  return (
    <Dialog
      title={`Delete ${runName(run)}?`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="danger" disabled={busy || !plan || !!plan.blocked} onClick={() => void go()}>
            Delete run
          </Button>
        </>
      }
    >
      {!plan && !err ? <p className="x-quiet">Reading what the run left in {run.folderName}…</p> : null}
      {plan?.blocked ? <p className="x-quiet">{plan.blocked}</p> : null}
      {plan && !plan.blocked ? (
        <div className="fb-rdel">
          <p className="x-quiet">This can't be undone. It removes:</p>
          <ul className="x-list">
            <li>The run from history, with its transcript and talks</li>
            {plan.runFiles ? (
              <li>
                Its files, <code>{plan.runFiles}</code>
              </li>
            ) : null}
            {own ? (
              <li>
                Its worktree <code>{own.path}</code>
                {own.dirty ? <strong className="x-warn"> · {plural(own.dirty, 'uncommitted file')} go with it</strong> : null}
              </li>
            ) : null}
            {agents.length ? (
              <li>
                {plural(agents.length, 'agent worktree')} under <code>.work/wt/{plan.runId}</code>
                {dirty ? <strong className="x-warn"> · {plural(dirty, 'uncommitted file')} go with them</strong> : null}
              </li>
            ) : null}
          </ul>
          {plan.branches.length ? (
            <fieldset className="x-branches">
              <label className="x-check">
                <input type="checkbox" checked={branches} disabled={!!plan.keepBranches} onChange={(e) => setBranches(e.target.checked)} />
                <span>Also delete its {plural(plan.branches.length, 'branch').replace('branchs', 'branches')}</span>
              </label>
              <ul className="x-blist">
                {plan.branches.map((b) => (
                  <li key={b.name}>
                    <code>{b.name}</code> <span className="x-bw">{branchWord(b)}</span>
                  </li>
                ))}
              </ul>
              {plan.keepBranches ? <p className="x-quiet">{plan.keepBranches}</p> : null}
              {branches && unsafe.length ? (
                <p className="x-warn" role="note">
                  <Icon name="error" size={14} /> {plural(unsafe.length, 'branch').replace('branchs', 'branches')} {unsafe.length === 1 ? 'holds' : 'hold'} work that is neither merged nor pushed. It is lost.
                </p>
              ) : null}
              {branches && plan.switchTo ? <p className="x-quiet">{run.folderName} goes back to {plan.switchTo} first.</p> : null}
            </fieldset>
          ) : null}
        </div>
      ) : null}
      {err ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {err}
        </p>
      ) : null}
    </Dialog>
  );
}
