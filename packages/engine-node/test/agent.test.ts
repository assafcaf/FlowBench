/** The agent worker: it sends only what the engine gives, and reports what the outputs hold after. */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerCtx } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { Workspace, hashOf, proveAgentFolders, runTurn, type TurnCall } from '../src/index.js';
import { repo, sh } from './support.js';

const ctx = (signal = new AbortController().signal): WorkerCtx => ({
  runId: 'r1',
  id: 'e1',
  signal,
  progress: () => undefined,
  permission: () => Promise.resolve(undefined),
  onMessage: () => undefined,
  pinned: { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'repo', base: 'a'.repeat(40), branch: 'run-1' } },
});

const turn = { kind: 'turn' as const, inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'Read .work/runs/r1/plan.md.', outputs: ['out.md'] };

describe('an agent turn', () => {
  it('ADR-0049: refuses, before any turn, a folder outside the run checkout and its worktrees, as a platform fault', async () => {
    const p = repo();
    const ws = new Workspace(p);
    // a single step and a nested copy work in the checkout; an item in a worktree under the run's worktrees
    expect(() => { proveAgentFolders(ws.place, p.dir, []); }).not.toThrow();
    expect(() => { proveAgentFolders(ws.place, join(p.worktrees, 'main-do-1-a1'), [p.files]); }).not.toThrow();
    expect(() => { proveAgentFolders(ws.place, p.dir, [join(p.dir, '..')]); }).toThrow(/Platform fault: .* outside the run's checkout and worktrees \(ADR-0049\)/);
    let ran = false;
    const outside = join(p.dir, '..', `elsewhere-${String(process.pid)}`);
    mkdirSync(outside, { recursive: true });
    await expect(
      runTurn(ws, () => {
        ran = true;
        return Promise.resolve({ stopReason: 'end_turn', last: '' });
      }, { ...turn, cwd: outside }, ctx()),
    ).rejects.toThrow(/Platform fault/);
    expect(ran).toBe(false);
  });

  it('names the files folder of a run made before the files moved into the checkout (W13)', async () => {
    const p = repo();
    const outside = join(p.dir, '..', `${p.runId}-files-${String(process.pid)}`);
    mkdirSync(outside, { recursive: true });
    const ws = new Workspace({ ...p, files: outside });
    let got: TurnCall | undefined;
    await runTurn(ws, (c) => {
      got = c;
      writeFileSync(join(p.dir, 'out.md'), 'o');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
    }, turn, ctx());
    expect(got?.readDirs).toEqual([p.dir, outside]);
  });

  it('starts a session from the brief, with run files reachable, and hashes its outputs', async () => {
    const p = repo();
    const ws = new Workspace(p);
    let got: TurnCall | undefined;
    const r = await runTurn(
      ws,
      (c) => {
        got = c;
        writeFileSync(join(p.dir, 'out.md'), 'o');
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1', tokens: { input: 1, output: 2 } });
      },
      { ...turn, item: '- one', needs: [{ capability: 'tracker', optional: false }] },
      ctx(),
    );
    // the brief as the engine wrote it: a run path stays a run path (ADR-0035, W16)
    expect(got?.text).toBe('Read .work/runs/r1/plan.md.');
    expect(got?.session).toBeUndefined();
    expect(got?.item).toBe('- one');
    expect(got?.needs).toEqual([{ capability: 'tracker', optional: false }]);
    // its own folder only: the run's files are in it (W13)
    expect(got?.readDirs).toEqual([p.dir]);
    expect(r).toEqual({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's1', tokens: { input: 1, output: 2 }, hashes: { 'out.md': hashOf(join(p.dir, 'out.md')) } });
  });

  it('reaches the run files from a worktree the workflow made, before the turn and for one made during it (ADR-0035)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    // a script step made a task worktree of its own inside the run checkout
    sh(p.dir, 'worktree', 'add', '-q', '-b', 'task/T2', join(p.dir, '.work', 'task-wt', 'r1', 'T2'), 'HEAD');
    const t2 = join(p.dir, '.work', 'task-wt', 'r1', 'T2');
    const t3 = join(p.dir, '.work', 'task-wt', 'r1', 'T3');
    await runTurn(
      ws,
      () => {
        // the agent writes its result by the run path, from inside the task worktree
        mkdirSync(join(t2, '.work', 'runs', 'r1', 'copies', '2'), { recursive: true });
        writeFileSync(join(t2, '.work', 'runs', 'r1', 'copies', '2', 'task-result.md'), 'two\n');
        // and makes another worktree mid-turn, writing there before any link exists
        sh(p.dir, 'worktree', 'add', '-q', '-b', 'task/T3', t3, 'HEAD');
        mkdirSync(join(t3, '.work', 'runs', 'r1', 'copies', '3'), { recursive: true });
        writeFileSync(join(t3, '.work', 'runs', 'r1', 'copies', '3', 'task-result.md'), 'three\n');
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
      },
      turn,
      ctx(),
    );
    expect(ws.read('.work/runs/r1/copies/2/task-result.md')).toBe('two\n');
    expect(ws.read('.work/runs/r1/copies/3/task-result.md')).toBe('three\n');
    // both worktrees now hold the link, and no commit of theirs sees it
    for (const d of [t2, t3]) {
      expect(realpathSync(join(d, '.work', 'runs', 'r1'))).toBe(realpathSync(p.files));
      expect(sh(d, 'status', '--porcelain').trim()).toBe('');
    }
  });

  it('fills the settings into the files the agent reads before its session starts, and sends the prompt as is (ADR-0041)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    writeFileSync(join(p.dir, 'role.md'), 'For {param:jira}.\n');
    let seen = '';
    let text = '';
    await runTurn(
      ws,
      (c) => {
        seen = readFileSync(join(p.dir, 'role.md'), 'utf8');
        text = c.text;
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
      },
      { ...turn, fill: { files: ['role.md'], params: { jira: 'PROJ' } } },
      ctx(),
    );
    expect(seen).toBe('For PROJ.\n');
    expect(text).toBe(turn.prompt);
  });

  it('passes the bound servers, the secrets by name and the model; reports cache tokens', async () => {
    const ws = new Workspace(repo());
    let got: TurnCall | undefined;
    const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    const r = await runTurn(
      ws,
      (c) => {
        got = c;
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', tokens, model: 'm-1', stderr: 'a warning' });
      },
      { ...turn, prompt: 'Use {param:token}.', bindings: [{ capability: 'tracker', servers: ['jira'] }], secrets: [{ param: 'token', secret: 'jira-token' }] },
      ctx(),
    );
    expect(got?.bindings).toEqual([{ capability: 'tracker', servers: ['jira'] }]);
    expect(got?.secrets).toEqual([{ param: 'token', secret: 'jira-token' }]);
    // the secret stays a name: the runner fills it, the brief never holds its value
    expect(got?.text).toBe('Use {param:token}.');
    expect(r).toMatchObject({ tokens, model: 'm-1', stderr: 'a warning' });
  });

  it('goes on in a session only with its id and words to say', async () => {
    const ws = new Workspace(repo());
    const calls: TurnCall[] = [];
    const runner = (c: TurnCall) => {
      calls.push(c);
      return Promise.resolve({ stopReason: 'end_turn', last: '', error: 'e' });
    };
    expect(await runTurn(ws, runner, { ...turn, fresh: false, session: 's1', say: 'Fix it.' }, ctx())).toMatchObject({ error: 'e' });
    await runTurn(ws, runner, { ...turn, fresh: false, session: 's1' }, ctx());
    await runTurn(ws, runner, { ...turn, fresh: true, session: 's1', say: 'x' }, ctx());
    // ADR-0063: a kept session reaches the runner as one it must continue, and only when it goes on in one
    await runTurn(ws, runner, { ...turn, fresh: false, session: 's1', say: 'Try 2.', keep: true }, ctx());
    await runTurn(ws, runner, { ...turn, fresh: true, keep: true }, ctx());
    expect(calls.map((c) => [c.session, c.text, c.keep])).toEqual([
      ['s1', 'Fix it.', undefined],
      [undefined, calls[1]?.brief, undefined],
      [undefined, calls[2]?.brief, undefined],
      ['s1', 'Try 2.', true],
      [undefined, calls[4]?.brief, undefined],
    ]);
  });

  it('a stopped turn is never reported as done', async () => {
    const ws = new Workspace(repo());
    const stop = new AbortController();
    const r = runTurn(
      ws,
      () => {
        stop.abort();
        return Promise.resolve({ stopReason: 'cancelled', last: '' });
      },
      turn,
      ctx(stop.signal),
    );
    await expect(r).rejects.toThrow('Stopped.');
  });
});
