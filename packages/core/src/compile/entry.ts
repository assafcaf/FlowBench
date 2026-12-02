/**
 * How a run is entered and how each step reports, shared by every target and the manifest: the
 * command per root Trigger, the workflow it starts, and the last line each step's performer prints.
 */
import type { Slug, Step, TriggerStep } from '@flowbench/schema';
import { decisionsOf } from '../graph/index.js';
import { escapeRe } from '../text/prose.js';
import { keyOf } from './fbsh.js';
import type { Model, WfInfo } from './model.js';

export const commandOf = (m: Model, t: TriggerStep): string => m.ns + (t.command ?? t.id);
/** Every Trigger a person (or a schedule or event) starts: one command each, across all the
 *  started workflows of the file, the main workflow first. */
export const rootTriggers = (m: Model): TriggerStep[] =>
  m.wfs.filter((i) => i.isRoot).flatMap((i) => i.g.steps.filter((s): s is TriggerStep => s.kind === 'trigger' && s.on !== 'called'));
/** The started workflow a Trigger belongs to. */
export const triggerWf = (m: Model, t: TriggerStep): WfInfo => m.wfs.find((i) => i.g.steps.includes(t)) ?? m.info(m.file.root);

/** The last line a step's performer prints, as the regex the manifest carries. */
export function reportLineOf(m: Model, wf: Slug, s: Step): string {
  const key = escapeRe(keyOf(wf, s.id));
  const inst = escapeRe(s.id) + (m.itemized(wf, s.id) ? '(-[0-9]+)?' : '');
  switch (s.kind) {
    case 'agent':
      return `^REPORT ${inst} (DONE|BLOCKED${s.canAskHuman ? '|ASK' : ''})( .*)?$`;
    case 'check':
      return `^VERDICT (PASS|FAIL) ${key}( exit=[0-9]+)?$`;
    case 'script':
      return `^SCRIPT (OK|FAILED) ${key}( exit=[0-9]+)?$`;
    case 'gate':
      return `^GATE ${key} (${decisionsOf(s).map(escapeRe).join('|')})$`;
    case 'workflow':
      return m.dispatchIn(wf, s.id) ? `^REPORT ${inst} (DONE|BLOCKED)( .*)?$` : `^WORKFLOW ${escapeRe(s.workflow)} (DONE|FAILED|HALTED)( .*)?$`;
    case 'trigger':
      if (s.on === 'called') return `^WORKFLOW ${escapeRe(wf)} START$`;
      return m.info(wf).isCalled ? `^((RUN|RESUME) [A-Za-z0-9_.-]+|WORKFLOW ${escapeRe(wf)} START)$` : '^(RUN|RESUME) [A-Za-z0-9_.-]+$';
    case 'end':
      return `^STEP ${key} done$`;
  }
}
