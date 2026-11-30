/** What runs inside a step: tallies from test output, lanes from log.md, lanes from Agent calls. */
import { describe, expect, it } from 'vitest';
import { diskLanes, endLanes, foldCall, movedToBackground, jobOf, lastLine, oneLine, reportOf, tallyOf } from '../src/runs/activity.js';
import { parseLog } from '../src/runs/fb.js';
import type { Lane } from '../src/runs/types.js';

describe('tallyOf: tests run so far, from what a script prints', () => {
  it('an explicit ::progress line wins, with its total and kinds', () => {
    expect(tallyOf('setup\n::progress 12/40 tests failed=1 passed=11\nrunning\n')).toEqual({ unit: 'tests', done: 12, total: 40, passed: 11, failed: 1 });
    expect(tallyOf('::progress 3 files\n')).toEqual({ unit: 'files', done: 3 });
  });
  it('reads the summary lines of Vitest, Jest, pytest, Mocha and node:test', () => {
    expect(tallyOf(' Test Files  1 failed | 9 passed (10)\n      Tests  2 failed | 120 passed | 3 skipped (125)\n')).toEqual({ unit: 'tests', done: 125, total: 125, passed: 120, failed: 2, skipped: 3 });
    expect(tallyOf('Tests:       1 failed, 2 skipped, 40 passed, 43 total\n')).toEqual({ unit: 'tests', done: 43, total: 43, passed: 40, failed: 1, skipped: 2 });
    expect(tallyOf('\x1b[31m===== 2 failed, 40 passed, 1 skipped in 3.20s =====\x1b[0m\n')).toEqual({ unit: 'tests', done: 43, passed: 40, failed: 2, skipped: 1 });
    expect(tallyOf('  40 passing (2s)\n  2 failing\n')).toEqual({ unit: 'tests', done: 42, passed: 40, failed: 2 });
    expect(tallyOf('ℹ tests 11\nℹ pass 10\nℹ fail 1\n')).toEqual({ unit: 'tests', done: 11, total: 11, passed: 10, failed: 1 });
  });
  it('counts TAP and go test lines live, with the TAP plan as the total', () => {
    expect(tallyOf('TAP version 13\n1..5\nok 1 - a\nnot ok 2 - b\nok 3 - c # SKIP later\n')).toEqual({ unit: 'tests', done: 3, total: 5, passed: 1, failed: 1, skipped: 1 });
    expect(tallyOf('=== RUN TestA\n--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n')).toEqual({ unit: 'tests', done: 2, passed: 1, failed: 1 });
  });
  it('counts only top-level TAP and go lines (subtests are indented)', () => {
    expect(tallyOf('TAP version 13\n# Subtest: suite\n    ok 1 - a\n    ok 2 - b\n    1..2\nok 1 - suite\nok 2 - c\n1..2\n')).toEqual({ unit: 'tests', done: 2, total: 2, passed: 2, failed: 0 });
    expect(tallyOf('--- PASS: TestA (0.00s)\n    --- PASS: TestA/x (0.00s)\n    --- PASS: TestA/y (0.00s)\n')).toEqual({ unit: 'tests', done: 1, passed: 1, failed: 0 });
  });
  it('reads pytest -q and a Jest run that only skipped', () => {
    expect(tallyOf('..\n2 passed in 0.01s\n')).toEqual({ unit: 'tests', done: 2, passed: 2, failed: 0 });
    expect(tallyOf('Tests:       5 skipped, 5 total\n')).toEqual({ unit: 'tests', done: 5, total: 5, passed: 0, failed: 0, skipped: 5 });
  });
  it('is undefined when the output shows no tests', () => {
    expect(tallyOf('building…\ndone in 3s\n')).toBeUndefined();
  });
});

describe('one line for the UI', () => {
  it('drops colour codes and carriage-return frames, and cuts long lines', () => {
    expect(oneLine('\x1b[32m 10%\r 50%\r 90%  \x1b[0m')).toBe('90%');
    expect(oneLine('x'.repeat(300))).toHaveLength(160);
    expect(lastLine('a\n::progress 1/2\n\n')).toBe('a');
  });
});

describe('lanes from log.md', () => {
  const log = parseLog(
    [
      '- 2026-11-30T09:00:00Z run started (/feature)',
      '- 2026-11-30T09:01:00Z DISPATCH main.implement.1 developer on codex',
      '- 2026-11-30T09:01:00Z DISPATCH main.implement.2 developer on codex',
      '- 2026-11-30T09:04:00Z REPORT implement-1 DONE wrote src/a.ts',
      '- 2026-11-30T09:05:00Z CHECK main.test.unit started: run-tests --ci',
      '- 2026-11-30T09:06:00Z SCRIPT main.lint started: lint',
      '- 2026-11-30T09:06:30Z SCRIPT FAILED main.lint exit=1',
    ].join('\n'),
  );
  const lanes = diskLanes(log, {
    out: { 'main.test.unit': { text: 'ok 1 - a\nnot ok 2 - b\n  running c…\n', mtime: '2026-11-30T09:05:40Z' }, 'main.lint': { text: 'x.ts: bad\n', mtime: '2026-11-30T09:06:30Z' } },
    prompt: { 'main.implement.2': 'Run r. Job: .flowbench/jobs/main/implement.md. Item 2: Add the settings page' },
  });
  it('an agent per dispatched item, with its item line and its REPORT', () => {
    expect(lanes.filter((l) => l.kind === 'agent')).toEqual([
      { id: 'd-main.implement.1', key: 'main.implement.1', kind: 'agent', who: 'developer', state: 'done', startedAt: '2026-11-30T09:01:00Z', endedAt: '2026-11-30T09:04:00Z', result: 'DONE wrote src/a.ts' },
      { id: 'd-main.implement.2', key: 'main.implement.2', kind: 'agent', who: 'developer', title: 'Add the settings page', state: 'running', startedAt: '2026-11-30T09:01:00Z' },
    ]);
  });
  it('an agent that asked waits; its question is the result; its folder gives its sign of life', () => {
    const l2 = diskLanes(parseLog('- 2026-11-30T09:01:00Z DISPATCH main.plan planner on codex\n- 2026-11-30T09:02:00Z REPORT plan ASK which db?'), { out: {}, prompt: {}, seen: { 'main.plan': '2026-11-30T09:02:00Z' } });
    expect(l2[0]).toMatchObject({ state: 'waiting', result: 'ASK which db?' });
    const l3 = diskLanes(parseLog('- 2026-11-30T09:01:00Z DISPATCH main.plan planner on codex'), { out: {}, prompt: {}, seen: { 'main.plan': '2026-11-30T09:03:00Z' } });
    expect(l3[0]).toMatchObject({ state: 'running', seenAt: '2026-11-30T09:03:00Z' });
  });
  it('with no turn working, a lane with no end line was stopped', () => {
    const l = diskLanes(parseLog('- 2026-11-30T09:05:00Z CHECK main.test.unit started: run-tests'), { out: {}, prompt: {} }, false);
    expect(l[0]).toMatchObject({ state: 'failed', result: 'Stopped before it ended', endedAt: '2026-11-30T09:05:00Z' });
  });
  it('a script or check, with its arguments, last line, tally and verdict', () => {
    expect(lanes.find((l) => l.key === 'main.test.unit')).toEqual({ id: 's-main.test.unit', key: 'main.test.unit', kind: 'script', who: 'run-tests', title: '--ci', state: 'running', startedAt: '2026-11-30T09:05:00Z', now: 'running c…', seenAt: '2026-11-30T09:05:40Z', tally: { unit: 'tests', done: 2, passed: 1, failed: 1 } });
    expect(lanes.find((l) => l.key === 'main.lint')).toMatchObject({ state: 'failed', result: 'Failed · exit=1', endedAt: '2026-11-30T09:06:30Z' });
    expect(lanes.find((l) => l.key === 'main.lint')!.now).toBeUndefined();
  });
});

describe('lanes from the Agent tool calls', () => {
  const prompt = 'Run feature-1. Job: .flowbench/jobs/main/implement.md. Item 3: Wire the API\nTalk to: reviewer';
  it('reads the step key and the item from the prompt; REPORT from the final text', () => {
    expect(jobOf(prompt)).toEqual({ key: 'main.implement.3', item: 'Wire the API' });
    expect(jobOf('Run x. Job: .flowbench/jobs/main/design.md')).toEqual({ key: 'main.design' });
    expect(jobOf('look around')).toBeUndefined();
    expect(jobOf('Run r. Job: .flowbench/jobs/main/build.md. Item 2: do a. Talk to: the names you gave "reviewer"')).toEqual({ key: 'main.build.2', item: 'do a' });
    expect(reportOf('All set.\n\n`REPORT implement-3 DONE branch=fb/x`\n')).toBe('DONE branch=fb/x');
  });
  it('an Agent call is a lane; its subagent calls say what it does now; its end sets the state', () => {
    const lanes: Lane[] = [];
    expect(foldCall(lanes, { id: 'x', title: 'Look', status: 'running', agent: { prompt: 'no job here', type: 'Explore' } }, 't0')).toBe(false);
    expect(foldCall(lanes, { id: 'a1', title: 'Wire the API', status: 'running', agent: { type: 'developer', description: 'Wire the API', prompt } }, 't1')).toBe(true);
    foldCall(lanes, { id: 'c1', parent: 'a1', title: 'Read src/api.ts', status: 'running' }, 't2');
    foldCall(lanes, { id: 'c1', parent: 'a1', title: 'Read src/api.ts', status: 'completed' }, 't3');
    foldCall(lanes, { id: 'c2', parent: 'a1', title: 'Edit src/api.ts', status: 'running' }, 't4');
    expect(lanes).toEqual([{ id: 'a-a1', key: 'main.implement.3', kind: 'agent', who: 'developer', title: 'Wire the API', state: 'running', startedAt: 't1', seenAt: 't4', tools: 1, now: 'Edit src/api.ts' }]);
    foldCall(lanes, { id: 'a1', title: 'Wire the API', status: 'completed', output: 'REPORT implement-3 BLOCKED tests fail' }, 't5');
    expect(lanes[0]).toMatchObject({ state: 'failed', result: 'BLOCKED tests fail', endedAt: 't5' });
    expect(lanes[0]!.now).toBeUndefined();
    // a call of a finished agent changes nothing
    expect(foldCall(lanes, { id: 'c3', parent: 'a1', title: 'Bash ls', status: 'running' }, 't6')).toBe(false);
  });
  it('ASK waits and comes back to life with its next calls; a retry replaces the finished try; a background call goes on', () => {
    const lanes: Lane[] = [];
    const ag = (id: string, background?: boolean) => ({ id, title: 'Plan', status: 'running' as const, agent: { type: 'planner', prompt: 'Run r. Job: .flowbench/jobs/main/plan.md', ...(background ? { background } : {}) } });
    foldCall(lanes, ag('p1'), 't1');
    foldCall(lanes, { id: 'p1', title: 'Plan', status: 'completed', output: 'REPORT plan ASK which db?' }, 't2');
    expect(lanes[0]).toMatchObject({ state: 'waiting', result: 'ASK which db?' });
    foldCall(lanes, { id: 'k', parent: 'p1', title: 'Read db.md', status: 'running' }, 't3');
    expect(lanes[0]).toMatchObject({ state: 'running', now: 'Read db.md' });
    foldCall(lanes, { id: 'p1', title: 'Plan', status: 'failed' }, 't4');
    foldCall(lanes, ag('p2'), 't5');
    expect(lanes.map((l) => l.id)).toEqual(['a-p2']);
    foldCall(lanes, { ...ag('p3', true), status: 'completed', output: 'Async agent launched' }, 't6');
    expect(lanes.find((l) => l.id === 'a-p3')).toMatchObject({ state: 'running' });
    // a foreground agent moved to the background (a message reached the turn): it goes on too
    foldCall(lanes, ag('p4'), 't7');
    foldCall(lanes, { id: 'p4', title: 'Plan', status: 'completed', output: 'Async agent launched successfully.\nagentId: x1\nThe agent is working in the background.' }, 't8');
    expect(lanes.find((l) => l.id === 'a-p4')).toMatchObject({ state: 'running' });
    expect(movedToBackground('REPORT plan DONE wrote the plan in the background')).toBe(false);
  });
  it('a report handed back through a tool (SubagentHandback) is the agent\'s report: ask, resume, ask again, done', () => {
    // as in run ship-20261130-230803: the Agent result only says the report was delivered
    const lanes: Lane[] = [];
    foldCall(lanes, { id: 's1', title: 'Write spec', status: 'running', agent: { type: 'spec-writer', prompt: 'Run r. Job: .flowbench/jobs/ship/spec.md' } }, 't1');
    const hand = (id: string, line: string, at: string) => {
      foldCall(lanes, { id, parent: 's1', title: 'SubagentHandback', status: 'running', report: line }, at);
      foldCall(lanes, { id, parent: 's1', title: 'SubagentHandback', status: 'completed', report: line }, at);
    };
    hand('h1', 'REPORT spec ASK Which venues first?', 't2');
    expect(lanes[0]).toMatchObject({ state: 'waiting', result: 'ASK Which venues first?' });
    // the Agent call ends without a REPORT line: it stays waiting with its question
    foldCall(lanes, { id: 's1', title: 'Write spec', status: 'completed', output: 'Report delivered to the parent; not repeated here.' }, 't3');
    expect(lanes[0]).toMatchObject({ state: 'waiting', result: 'ASK Which venues first?' });
    // the answer reaches it: it works again, asks again, then hands back DONE
    foldCall(lanes, { id: 'k1', parent: 's1', title: 'Read request.md', status: 'completed' }, 't4');
    expect(lanes[0]).toMatchObject({ state: 'running' });
    hand('h2', 'REPORT spec ASK Is Habima off limits?', 't5');
    expect(lanes[0]).toMatchObject({ state: 'waiting', result: 'ASK Is Habima off limits?' });
    foldCall(lanes, { id: 'k2', parent: 's1', title: 'Write spec.md', status: 'completed' }, 't6');
    hand('h3', 'REPORT spec DONE', 't7');
    expect(lanes[0]).toMatchObject({ state: 'done', result: 'DONE', endedAt: 't7' });
  });
  it('a handback corrects an agent already taken as done; the same report again changes nothing', () => {
    // as in a run whose agent was saved as done before handbacks were read
    const lanes: Lane[] = [{ id: 'a-s1', key: 'ship.spec', kind: 'agent', who: 'spec-writer', state: 'done', startedAt: 't0', endedAt: 't1', result: 'DONE' }];
    expect(foldCall(lanes, { id: 'h1', parent: 's1', title: 'SubagentHandback', status: 'completed', report: 'REPORT spec ASK Which source?' }, 't2')).toBe(true);
    expect(lanes[0]).toMatchObject({ state: 'waiting', result: 'ASK Which source?' });
    expect(lanes[0]!.endedAt).toBeUndefined();
    expect(foldCall(lanes, { id: 'h1', parent: 's1', title: 'SubagentHandback', status: 'completed', report: 'REPORT spec ASK Which source?' }, 't3')).toBe(false);
    // a call without a report does not reopen a finished agent
    foldCall(lanes, { id: 'h2', parent: 's1', title: 'SubagentHandback', status: 'completed', report: 'REPORT spec DONE spec written' }, 't4');
    expect(lanes[0]).toMatchObject({ state: 'done', result: 'DONE spec written', endedAt: 't4' });
    expect(foldCall(lanes, { id: 'k9', parent: 's1', title: 'Read spec.md', status: 'completed' }, 't5')).toBe(false);
    expect(lanes[0]!.state).toBe('done');
  });
  it('a turn that ends leaves no agent running', () => {
    const lanes: Lane[] = [{ id: 'a-1', key: 'main.design', kind: 'agent', who: 'designer', state: 'running', now: 'Read x' }];
    expect(endLanes(lanes, 't9')).toBe(true);
    expect(lanes[0]).toMatchObject({ state: 'failed', endedAt: 't9', result: 'Stopped before it ended' });
  });
});

describe('which expected files the run wrote', () => {
  it('a run-folder file that exists; elsewhere only one changed since the run began', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, utimesSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { withMade } = await import('../src/runs/manager.js');
    const dir = mkdtempSync(join(tmpdir(), 'fb-made-'));
    mkdirSync(join(dir, '.work/runs/R'), { recursive: true });
    writeFileSync(join(dir, '.work/runs/R/spec.md'), 'x');
    writeFileSync(join(dir, 'README.md'), 'old');
    utimesSync(join(dir, 'README.md'), new Date('2026-01-01'), new Date('2026-01-01'));
    writeFileSync(join(dir, 'new.ts'), 'new');
    const steps = withMade({ folder: dir, startedAt: '2026-06-01T00:00:00Z' }, [
      { key: 'm.a', name: 'A', kind: 'agent', depth: 0, outputs: ['.work/runs/R/spec.md', '.work/runs/R/plan.md', 'README.md', 'new.ts'] },
      { key: 'm.b', name: 'B', kind: 'agent', depth: 0 },
    ]);
    expect(steps[0]!.made).toEqual(['.work/runs/R/spec.md', 'new.ts']);
    expect(steps[1]!.made).toBeUndefined();
  });
});

describe('tool calls that mention flowbench are ordinary work', () => {
  it('only the flowbench MCP tools are the studio own; reading a job file or running fb.sh is not', async () => {
    const { errorOf, isFlowbench } = await import('../src/acp.js');
    const call = (o: Record<string, unknown>) => ({ toolCallId: 'x', ...o }) as never;
    expect(isFlowbench(call({ title: 'mcp__flowbench__validate', _meta: { claudeCode: { toolName: 'mcp__flowbench__validate' } } }))).toBe(true);
    expect(isFlowbench(call({ title: 'validate (flowbench MCP Server)' }))).toBe(true);
    expect(isFlowbench(call({ title: 'Read .flowbench/jobs/build/implement.md', rawInput: { file_path: '.flowbench/jobs/build/implement.md' }, _meta: { claudeCode: { toolName: 'Read' } } }))).toBe(false);
    expect(isFlowbench(call({ title: 'bash .flowbench/bin/fb.sh state R', _meta: { claudeCode: { toolName: 'Bash' } } }))).toBe(false);
    // a failed call says why: its last output lines
    expect(errorOf(call({ content: [{ type: 'content', content: { type: 'text', text: '<tool_use_error>\nnpm test\n\nFAIL test/mailbox.test.js\nexit 1</tool_use_error>' } }] }))).toBe('npm test\nFAIL test/mailbox.test.js\nexit 1');
    expect(errorOf(call({}))).toBeUndefined();
  });
});
