/**
 * The Run dialog's plan and launch (design-2 §1.2): a dry run for each picked repo (only the
 * latest answer counts), then the launch, whose stage rows move live from the stream. A failure
 * stops at its stage; the repo changing since the plan brings a new plan to confirm again.
 */
import { useEffect, useRef, useState } from 'react';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { errorText } from '../server/http';
import { launch, planLaunch, type LaunchPlan, type LaunchStep } from './api';
import { liveSteps } from './dialogModel';
import { useRuns } from './store';

export type LaunchPhase = 'plan' | 'launching' | 'failed';

export function useLaunchPlan({ project, workflow, version, path, onStarted }: { project: string; workflow: Slug; version: { n: number; doc: WorkflowFile }; path: string | undefined; onStarted: (rid: string) => void }) {
  const [plan, setPlan] = useState<LaunchPlan | undefined>();
  const [planning, setPlanning] = useState(false);
  const [phase, setPhase] = useState<LaunchPhase>('plan');
  const [failed, setFailed] = useState<LaunchStep[] | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const asked = useRef(0);
  /** The repo's own files the person chose to replace with the workflow's (the dress stage's offer), for this repo. */
  const [replace, setReplace] = useState<string[]>([]);
  const heard = useRuns((s) => (plan ? s.launches[plan.token] : undefined));

  const look = async (folder: string | undefined = path, files: string[] = replace) => {
    if (!folder) return;
    const n = ++asked.current;
    setPlanning(true);
    setNote(undefined);
    setFailed(undefined);
    setPhase('plan');
    try {
      const p = await planLaunch({ project, workflow, version: version.n, doc: version.doc, folder, ...(files.length ? { replace: files } : {}) });
      if (n === asked.current) setPlan(p);
    } catch (e) {
      if (n !== asked.current) return;
      setPlan(undefined);
      setNote(errorText(e, 'The plan could not be made.'));
    } finally {
      if (n === asked.current) setPlanning(false);
    }
  };
  useEffect(() => {
    setPlan(undefined);
    setReplace([]);
    void look(path, []);
    // A new folder: a new plan.
  }, [path]);

  /** Launches the plan; `body` is what the dialog asked for (inputs, command, settings). */
  const start = async (plan: LaunchPlan, body: { inputs: Record<string, string>; command?: string; settings?: Record<string, string> }) => {
    setNote(undefined);
    setPhase('launching');
    try {
      const a = await launch({ token: plan.token, ...body });
      if (a.ok) return onStarted(a.rid);
      if (a.plan) {
        // The repo changed since the plan: show the new one, to confirm again.
        setPlan(a.plan);
        setPhase('plan');
        setNote(a.error);
        return;
      }
      setFailed(a.steps);
      setNote(a.steps?.some((s) => s.state === 'failed') ? undefined : a.error);
      setPhase('failed');
    } catch (e) {
      setNote(errorText(e, 'The run did not start.'));
      setPhase('failed');
    }
  };

  /** Plans again with the dress stage's conflicting files replaced by the workflow's version. */
  const replaceFiles = async (files: string[]) => {
    const next = [...new Set([...replace, ...files])].sort();
    setReplace(next);
    await look(path, next);
  };

  const steps = !plan ? [] : phase === 'launching' ? liveSteps(plan.steps, heard) : phase === 'failed' ? (failed ?? liveSteps(plan.steps, heard).map((s) => (s.state === 'running' ? { ...s, state: 'failed' as const } : s))) : plan.steps;
  return { plan, planning, phase, note, setNote, look, start, steps, replaceFiles };
}
