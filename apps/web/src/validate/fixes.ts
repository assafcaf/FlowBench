/** One-click fixes for diagnostics whose fix is a pick (docs/03 §3.3). */
import type { Diagnostic } from '@flowbench/schema';
import { editor } from '../store/editor';
import { removeConnection, removeStep, stepOf, wfOf } from '../store/ops';
import { entityHref } from '../store/route';
import { moveToOwnWorkflow } from '../store/split';

export function fixLabel(d: Diagnostic): string | undefined {
  switch (d.fix?.action) {
    case 'pick-agent':
      return 'Pick an agent';
    case 'pick-artifact':
      return 'Pick a type';
    case 'set-max-attempts':
      return 'Allow 3 tries';
    case 'connect-port':
      return 'Show port';
    case 'remove':
      return 'Remove';
    case 'split-workflow':
      return 'Move to its own workflow';
    default:
      return undefined;
  }
}

/** A model missing from a target's model map (T2): the fix is on the Project page. */
export const isModelMap = (d: Diagnostic): boolean => d.rule === 'T2';

/** Open the Project page at the targets' model map. */
export function openModelMap(): void {
  editor().getState().navigate({ screen: 'project' });
  setTimeout(() => {
    const el = document.getElementById('model-map') ?? document.getElementById('targets');
    el?.scrollIntoView({ block: 'center' });
    el?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
  }, 80);
}

/** Selects what a diagnostic points at (and centres it). */
export function reveal(d: Diagnostic): void {
  if (isModelMap(d)) return openModelMap();
  const st = editor().getState();
  const { workflow, step, connection, entity } = d.at;
  if (workflow && step) return st.goToStep(workflow, step);
  if (workflow && connection) {
    const c = wfOf(st.doc, workflow)?.connections.find((x) => x.id === connection);
    if (c) st.goToStep(workflow, c.from.step);
    st.select({ kind: 'connection', id: connection });
    return;
  }
  if (entity && entity.kind !== 'param') {
    location.hash = entityHref(entity.kind, entity.name);
    return;
  }
  if (workflow) st.navigate({ screen: 'workflow', workflow });
}

export function applyFix(d: Diagnostic): void {
  const st = editor().getState();
  const { workflow: wf, step, connection, port } = d.at;
  switch (d.fix?.action) {
    case 'pick-agent': {
      if (!wf || !step) return reveal(d);
      return st.pick({
        kind: 'agent',
        title: 'Pick the agent for this step',
        allowNew: true,
        onPick: (name) =>
          st.edit((doc) => {
            const s = stepOf(doc, wf, step);
            if (s?.kind === 'agent') s.agent = name;
          }),
      });
    }
    case 'pick-artifact': {
      if (!wf || !step) return reveal(d);
      return st.pick({
        kind: 'artifact',
        title: `Pick the artifact type${port ? ` for ${port}` : ''}`,
        allowNew: true,
        onPick: (name) =>
          st.edit((doc) => {
            const s = stepOf(doc, wf, step);
            for (const p of [...(s?.inputs ?? []), ...(s?.outputs ?? [])]) if (!port || p.name === port) p.artifact = name;
          }),
      });
    }
    case 'set-max-attempts': {
      if (!wf || !connection) return reveal(d);
      st.edit((doc) => {
        const c = wfOf(doc, wf)?.connections.find((x) => x.id === connection);
        if (c) c.maxAttempts = 3;
      });
      return reveal(d);
    }
    case 'remove': {
      if (wf && connection) {
        st.edit((doc) => {
          const w = wfOf(doc, wf);
          if (w) removeConnection(w, connection);
        });
        return st.toast('Removed the connection', true);
      }
      if (wf && step && port) {
        st.edit((doc) => {
          const s = stepOf(doc, wf, step);
          if (!s) return;
          if (s.inputs) s.inputs = s.inputs.filter((p) => p.name !== port);
          if (s.outputs) s.outputs = s.outputs.filter((p) => p.name !== port);
        });
        return st.toast(`Removed port ${port}`, true);
      }
      if (wf && step) {
        st.edit((doc) => removeStep(doc, wf, step));
        return st.toast('Removed the block', true);
      }
      return reveal(d);
    }
    case 'split-workflow': {
      if (!wf) return reveal(d);
      moveToOwnWorkflow(wf);
      return reveal(d);
    }
    default:
      return reveal(d);
  }
}
