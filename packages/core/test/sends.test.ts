/** Message connections the engine delivers (ADR-0018): a note to an agent step working beside it. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { runPlan } from '../src/index.js';

const MINI = fileURLToPath(new URL('../../../examples/dogfood/mini.workflow.json', import.meta.url));

/** The mini workflow with a second agent beside the writer, and a note from the writer to it. */
function withNote(): WorkflowFile {
  const f = JSON.parse(readFileSync(MINI, 'utf8')) as WorkflowFile;
  const w = f.workflows[0];
  const write = w?.steps.find((s) => s.id === 'write');
  if (!w || !write) throw new Error(`${MINI} has no first workflow with a "write" step; this test edits that step`);
  if (write.kind === 'agent') write.outputs = [...(write.outputs ?? []), { name: 'tip', artifact: 'note' }];
  w.steps.splice(2, 0, { id: 'review', kind: 'agent', name: 'Review', agent: 'writer', task: 'Review the request.', inputs: [{ name: 'request', artifact: 'request' }, { name: 'tips', artifact: 'note', required: false }], outputs: [{ name: 'review', artifact: 'note' }] } as never);
  w.connections.push(
    { id: 'c5', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'review', port: 'request' } } as never,
    { id: 'c6', kind: 'message', from: { step: 'write', port: 'tip' }, to: { step: 'review', port: 'tips' } } as never,
    { id: 'c7', kind: 'handoff', from: { step: 'review', port: 'review' }, to: { step: 'ok', port: 'note' } } as never,
  );
  return f;
}

describe('message connections in the run plan (ADR-0018)', () => {
  it('a note to an agent step in the same stage is one the engine delivers', () => {
    const r = runPlan(withNote());
    if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
    const write = r.plan.workflows['main']?.steps['write'];
    expect(write?.kind === 'agent' && write.sends).toEqual([{ to: 'review', file: '.work/runs/{run}/note.md' }]);
    const review = r.plan.workflows['main']?.steps['review'];
    expect(review?.kind === 'agent' && review.sends).toBeUndefined();
  });
});
