/** The agent worker: it sends only what the engine gives, and reports what the outputs hold after. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerCtx } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { Workspace, hashOf, runTurn, type TurnCall } from '../src/index.js';
import { repo } from './support.js';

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
    expect(got?.readDirs).toEqual([p.dir, p.files]);
    expect(r).toEqual({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: 's1', tokens: { input: 1, output: 2 }, hashes: { 'out.md': hashOf(join(p.dir, 'out.md')) } });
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
        return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', tokens, model: 'm-1' });
      },
      { ...turn, prompt: 'Use {param:token}.', bindings: [{ capability: 'tracker', servers: ['jira'] }], secrets: [{ param: 'token', secret: 'jira-token' }] },
      ctx(),
    );
    expect(got?.bindings).toEqual([{ capability: 'tracker', servers: ['jira'] }]);
    expect(got?.secrets).toEqual([{ param: 'token', secret: 'jira-token' }]);
    // the secret stays a name: the runner fills it, the brief never holds its value
    expect(got?.text).toBe('Use {param:token}.');
    expect(r).toMatchObject({ tokens, model: 'm-1' });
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
    expect(calls.map((c) => [c.session, c.text])).toEqual([
      ['s1', 'Fix it.'],
      [undefined, calls[1]?.brief],
      [undefined, calls[2]?.brief],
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
