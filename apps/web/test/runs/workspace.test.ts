/**
 * The run as a workspace (docs/runs-workspace.md): agents as a tree at any depth, finished
 * siblings folded, the counts direct and in all, the step list holding what started, levels down
 * into nested workflows and their copies. Fixture: fixtures/pad-like (ship › build).
 */
import { asShown } from '../../src/store/names';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { workflowOf } from '../../src/runs/graph';
import type { Lane, NeedsItem, RunView, StepRow } from '../../src/runs/api';
import { activePath, countWork, foldSiblings, listedSteps, foldWord, laneTree, levelWords, nameOf, nextOf, openHalt, scopeAt, tileWork, workWords } from '../../src/runs/workspaceModel';

// as the run page draws it: named and with nested ports (ADR-0052)
const doc = asShown(JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile);
const ship = workflowOf(doc, 'ship')!;

const L = (id: string, key: string, who: string, state: Lane['state'], parent?: string): Lane => ({ id, key, kind: 'agent', who, state, ...(parent ? { parent } : {}) });
const row = (key: string, status?: StepRow['status'], kind = 'agent'): StepRow => ({ key, name: key, kind, depth: key.split('.').length - 2, ...(status ? { status } : {}) });
const runOf = (steps: StepRow[], lanes: Lane[] = []): RunView =>
  ({ rid: 'r', runId: 'R', folder: '/f', folderName: 'f', command: '/ship', workflow: 'Ship', workflowId: 'ship', state: 'running', startedAt: '2026-12-01T08:00:00Z', open: 0, steps, lanes, items: [], files: [] }) as RunView;

describe('who works in a step', () => {
  const lanes = [
    L('a-s', 'ship.spec', 'spec-writer', 'running'),
    ...[1, 2, 3, 4, 5].map((n) => L(`a-r${n}`, 'ship.spec', 'researcher', n === 4 ? 'failed' : 'done', 'a-s')),
    L('a-r6', 'ship.spec', 'researcher', 'running', 'a-s'),
    L('a-f1', 'ship.spec', 'fetch', 'running', 'a-r6'),
    L('a-p', 'ship.plan', 'planner', 'done'),
  ];

  it('nests an agent an agent started under it, at any depth', () => {
    const t = laneTree(lanes, 'ship.spec');
    expect(t.map((n) => n.lane.id)).toEqual(['a-s']);
    expect(t[0]!.kids.map((n) => n.lane.id)).toEqual(['a-r1', 'a-r2', 'a-r3', 'a-r4', 'a-r5', 'a-r6']);
    expect(t[0]!.kids[5]!.kids.map((n) => n.lane.id)).toEqual(['a-f1']);
    expect(countWork(t)).toEqual({ direct: 1, total: 8, needs: 0, running: 3 });
    expect(workWords(countWork(t))).toBe('1 agent · 7 subagents');
    expect(tileWork(t)).toBe('spec-writer · 7 sub');
    expect(levelWords(t)).toEqual([
      { depth: 1, text: 'researcher ×6 · 4 done, 1 working, 1 failed' },
      { depth: 2, text: 'fetch ×1 · 1 working' },
    ]);
  });

  it('folds finished siblings while others work, and a whole finished group with its failures', () => {
    const kids = laneTree(lanes, 'ship.spec')[0]!.kids;
    const rows = foldSiblings(kids, new Set());
    // the failed one stays in view while one still works; the done ones fold
    expect(rows.map((r) => (r.kind === 'fold' ? foldWord(r) : r.node.lane.id))).toEqual(['+4 done', 'a-r4', 'a-r6']);
    const done = kids.slice(0, 5);
    const all = foldSiblings(done, new Set());
    expect(all.map((r) => (r.kind === 'fold' ? foldWord(r) : r.node.lane.id))).toEqual(['researcher ×5 · 1 failed']);
    // the selected agent never folds away
    expect(foldSiblings(done, new Set(['a-r2'])).map((r) => (r.kind === 'fold' ? foldWord(r) : r.node.lane.id))).toEqual(['+4 done · 1 failed', 'a-r2']);
    // under FOLD_AT siblings nothing folds
    expect(foldSiblings(done.slice(0, 3), new Set()).every((r) => r.kind === 'lane')).toBe(true);
  });

  it('names an agent by its item, one an agent started by its own name', () => {
    const ls = [L('a-2', 'build.implement.2', 'implementer', 'running'), L('a-x', 'build.implement.2', 'explorer', 'running', 'a-2')];
    expect(nameOf(ls[0]!, ls)).toBe('implementer · 2');
    expect(nameOf(ls[1]!, ls)).toBe('explorer');
  });
});

describe('the step list holds what started', () => {
  it('lists started steps in order; idle ones stay on the graph, unless selected', () => {
    const run = runOf([row('ship.start', 'done', 'trigger'), row('ship.spec', 'start')]);
    const s = scopeAt(doc, ship, run, []);
    expect(listedSteps(s).map((x) => x.id)).toEqual(['start', 'spec']);
    expect(listedSteps(s, 'plan').map((x) => x.id)).toEqual(['start', 'spec', 'plan']);
  });
});

describe('levels', () => {
  it('opens the nested workflow at work, and goes back by the crumbs', () => {
    const run = runOf([row('ship.start', 'done', 'trigger'), row('ship.spec', 'done'), row('ship.approve-spec', 'done', 'gate'), row('ship.plan', 'done'), row('ship.build', 'start', 'workflow'), row('build.implement', 'start')]);
    const path = activePath(doc, ship, run);
    expect(path).toEqual([{ block: 'build' }]);
    const s = scopeAt(doc, ship, run, path);
    expect(s.wf.id).toBe('build');
    expect(s.crumbs.map((c) => c.name)).toEqual(['Run', 'Build']);
    expect(s.states.get('implement')?.state).toBe('running');
  });

  it('says what comes next, a loop with its tries', () => {
    expect(nextOf(ship, 'approve-spec').map((n) => (n.loop ? `↺ ${n.step.id} ≤${n.loop.max}` : n.step.id))).toEqual(['plan', '↺ spec ≤3']);
  });
});

describe('a halt card holds the one text field (ADR-0051)', () => {
  const halt = (over: Partial<NeedsItem> = {}): NeedsItem => ({ id: 'halt3', rid: 'r', kind: 'halt', key: 'ship.build', step: 'Build', question: 'Build halted', since: '2026-12-01T08:00:00Z', answers: [], show: [], ...over }) as NeedsItem;

  it('a selection with an open halt names it, so the box under it offers no second text field', () => {
    expect(openHalt([halt()])?.id).toBe('halt3');
  });

  it('an answered or expired halt, or another kind of request, leaves the box as it is', () => {
    expect(openHalt([halt({ answered: { answer: 'retry', label: 'Retry', at: '2026-12-01T08:01:00Z', by: 'you' } }), halt({ expired: true }), halt({ kind: 'gate' })])).toBeUndefined();
  });
});
