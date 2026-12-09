/**
 * Whether a saved version runs, and at which workflows, is the Registry's verdict (QA P13-1): the
 * compiler judged it when the version was published. Run and the Run dialog quote it and never
 * work it out again from the document, so the Registry and the web give the same answer.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWorkflowText, type Slug, type WorkflowFile } from '@flowbench/schema';
import { registryClient } from '../../src/registry/client';
import * as P from '../../src/store/projects';
import { runBlocker } from '../../src/runs/dialogModel';
import { isStarted } from '../../src/shell/wfTree';
import { inProcess } from './support';

/** The QA case: the main workflow is an empty Start → Done, beside a started workflow with steps. */
function emptyRoot(): WorkflowFile {
  const p = parseWorkflowText(readFileSync(new URL('../../../../fixtures/invalid/warnings/f34-started-workflow-with-no-step.json', import.meta.url), 'utf8'));
  if (!p.ok) throw new Error('the fixture does not parse');
  return { ...p.value, root: 'hotfix' as Slug };
}

async function published(doc: WorkflowFile) {
  const r = inProcess();
  const client = registryClient(r.transport);
  P.setRegistryClient(client);
  const made = await client.createProject(undefined, 'Empty main', doc, 'first');
  return { client, project: made.project, loaded: await P.readProject(made.project) };
}

describe('a version whose main workflow is empty, beside a started workflow with steps', () => {
  it('Run starts only at the workflows the Registry says the plan starts at', async () => {
    const { client, project, loaded } = await published(emptyRoot());
    const v = loaded.versions[0];
    if (!v) throw new Error('no version');
    const head = await client.getVersion(project, v.n);
    expect(head.runnable).toBe(true);
    const entries = (await client.getPlan(project, v.n)).plan.entries.map((e) => e.workflow);
    expect(entries).toEqual(['ship']);
    expect(v.verdict).toEqual({ runnable: true, entries });
    // the same answer, workflow by workflow
    for (const wf of v.doc.workflows.filter((w) => isStarted(v.doc, w.id))) expect(runBlocker({ version: v, workflow: wf.id }) === undefined).toBe(entries.includes(wf.id));
    expect(runBlocker({ version: v, workflow: 'hotfix' as Slug })).toBe(`v1 doesn't start at "Hotfix": it has no step between its Trigger and its End`);
  });

  it('with no started workflow that has steps, the version is not runnable and Run quotes the Registry\'s first problem', async () => {
    const d = emptyRoot();
    const { client, project, loaded } = await published({ ...d, workflows: d.workflows.filter((w) => w.id === 'hotfix') });
    const v = loaded.versions[0];
    if (!v) throw new Error('no version');
    const head = await client.getVersion(project, v.n);
    expect(head.runnable).toBe(false);
    expect(v.verdict).toEqual({ runnable: false, problems: head.problems });
    expect(runBlocker({ version: v, workflow: 'hotfix' as Slug })).toBe(`v1 won't run yet: ${head.problems[0]?.message ?? ''}`);
  });

  it('a version that cannot run as it is kept opens the Run dialog, whose Check says why and offers the way on (ADR-0058, P7-2)', () => {
    const d = emptyRoot();
    const verdict = { runnable: false as const, problems: [{ message: 'v2 keeps a run plan in a format this FlowBench cannot read.' }] };
    expect(runBlocker({ version: { n: 2, doc: d, verdict, republish: 'plan-unreadable' }, workflow: 'hotfix' as Slug })).toBeUndefined();
    expect(runBlocker({ version: { n: 2, doc: d, verdict, republish: 'does-not-compile' }, workflow: 'hotfix' as Slug })).toBeUndefined();
    // any other version that won't run stays off, quoting the Registry
    expect(runBlocker({ version: { n: 2, doc: d, verdict }, workflow: 'hotfix' as Slug })).toBe("v2 won't run yet: v2 keeps a run plan in a format this FlowBench cannot read.");
  });

  it('never works the verdict out again from the document: a version kept as runnable runs', () => {
    // A version an older compiler published as runnable (the PC's v2) is runnable here too; publishing it again is P7-2's.
    const d = emptyRoot();
    expect(runBlocker({ version: { n: 2, doc: d, verdict: { runnable: true, entries: ['hotfix'] } }, workflow: 'hotfix' as Slug })).toBeUndefined();
  });
});
