/**
 * The Run dialog's plan and launch (design-2 §1.2, ADR-0048): a dry run for each picked repo (only
 * the latest answer counts), then the launch, whose stage rows move live from the stream. A failure
 * stops at its stage; the branch moving since the plan brings the new plan to confirm. A note that
 * asks for an action carries it (`act`, QA P5-4).
 */
import { useEffect, useRef, useState } from 'react';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { errorText } from '../server/http';
import { launch, planLaunch, type LaunchAct, type LaunchPlan, type LaunchStep } from './api';
import { checkingSteps, liveSteps } from './dialogModel';
import { useRuns } from './store';

export type LaunchPhase = 'plan' | 'launching' | 'failed';
/** A line under the dialog; `act` is the button it carries when it asks for something. */
export type LaunchNote = { text: string; act?: LaunchAct };

/** Where the run starts (ADR-0059 item 6): the folder's checked-out branch when absent. */
export type StartFrom = { branch: string } | { run: string };

export function useLaunchPlan({ project, workflow, version, path, from, picks = 0, onStarted }: { project: string; workflow: Slug; version: { n: number; doc: WorkflowFile }; path: string | undefined; from?: StartFrom | undefined; picks?: number; onStarted: (rid: string) => void }) {
  const [plan, setPlan] = useState<LaunchPlan | undefined>();
  const [planning, setPlanning] = useState(false);
  const [phase, setPhase] = useState<LaunchPhase>('plan');
  const [failed, setFailed] = useState<LaunchStep[] | undefined>();
  const [note, setNote] = useState<LaunchNote | undefined>();
  const asked = useRef(0);
  /** The person chose to run on the workflow's version of the files that conflict with it (Check's offer), for this repo. */
  const [replace, setReplace] = useState(false);
  const heard = useRuns((s) => (plan ? s.launches[plan.token] : undefined));

  const look = async (folder: string | undefined = path, swap: boolean = replace) => {
    if (!folder) return;
    const n = ++asked.current;
    setPlanning(true);
    setNote(undefined);
    setFailed(undefined);
    setPhase('plan');
    try {
      const p = await planLaunch({ project, workflow, version: version.n, doc: version.doc, folder, ...(from ? { from } : {}), ...(swap ? { replace: true } : {}) });
      if (n === asked.current) setPlan(p);
    } catch (e) {
      if (n !== asked.current) return;
      setPlan(undefined);
      setNote({ text: errorText(e, 'The plan could not be made.'), act: 'look' });
    } finally {
      if (n === asked.current) setPlanning(false);
    }
  };
  // QA P10-2: Check runs when the dialog opens and on every repo or version pick, never only at Run
  useEffect(() => {
    setPlan(undefined);
    setReplace(false);
    void look(path, false);
  }, [path, picks, project, workflow, version.n, from === undefined ? '' : 'branch' in from ? `b:${from.branch}` : `r:${from.run}`]);

  /** Launches the plan; `body` is what the dialog asked for (inputs, command, settings). */
  const start = async (plan: LaunchPlan, body: { inputs: Record<string, string>; command?: string; settings?: Record<string, string>; push?: string; trials?: number }) => {
    setNote(undefined);
    setPhase('launching');
    try {
      const a = await launch({ token: plan.token, ...body });
      if (a.ok) return onStarted(a.rid);
      if (a.plan) {
        // The repo changed since the plan: show the new one, to confirm again.
        setPlan(a.plan);
        setPhase('plan');
        setNote({ text: a.error });
        return;
      }
      setFailed(a.steps);
      setNote(a.steps?.some((s) => s.state === 'failed') ? undefined : { text: a.error, act: 'look' });
      setPhase('failed');
    } catch (e) {
      setNote({ text: errorText(e, 'The run did not start.'), act: 'look' });
      setPhase('failed');
    }
  };

  /** Plans again running on the workflow's version of the conflicting files (theirs stay on their branch). */
  const replaceFiles = async () => {
    setReplace(true);
    await look(path, true);
  };

  const steps = !plan ? [] : planning && phase === 'plan' ? checkingSteps(plan.steps, plan.folderName) : phase === 'launching' ? liveSteps(plan.steps, heard) : phase === 'failed' ? (failed ?? liveSteps(plan.steps, heard).map((s) => (s.state === 'running' ? { ...s, state: 'failed' as const } : s))) : plan.steps;
  return { plan, planning, phase, note, setNote, look, start, steps, replaceFiles };
}
