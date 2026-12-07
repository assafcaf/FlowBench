/**
 * ADR-0048 amendment 5 at the engine's door: a run may push to its repository's own origin, with
 * the credential the person granted in the Run dialog and no other. The check says where it can
 * push and what can be granted; the start records the grant by name; the run's git is answered
 * with it, its agents never inherit it, and its value never reaches the log.
 */
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { checkEvent, type EngineEvent } from '@flowbench/contracts';
import { clone, command, engine, settled, sh, startBody, tmp, writingRunner, type TestEngine } from './support.js';
import type { TurnCall } from '@flowbench/engine-node';

const TOKEN = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE';
const ORIGIN = 'https://example.invalid/me/app.git';

/** Git in `cwd` from another process, as an agent runs it: no prompt; its exit and what it said. */
function git(cwd: string, args: string[], input = ''): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const c = spawn('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' } });
    let out = '';
    let err = '';
    c.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    c.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    c.on('error', reject);
    c.on('close', (code) => {
      resolve({ ok: code === 0, out, err });
    });
    c.stdin.end(input);
  });
}

async function events(e: TestEngine, runId: string): Promise<EngineEvent[]> {
  const page = await e.get(`/v1/runs/${runId}/events?limit=1000`);
  return (page.body as { events: unknown[] }).events.map((x) => {
    const r = checkEvent(x);
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  });
}

describe("a run pushes to its repository's origin with the credential the person granted (ADR-0048 amendment 5)", () => {
  it('the check says where it can push and offers the machine\'s secrets; a granted start records the grant by name, git is given it, the agent and the log are not', async () => {
    const c = clone();
    sh(c.dir, 'remote', 'add', 'origin', 'https://me:old-token@example.invalid/me/app.git');
    const calls: TurnCall[] = [];
    const runner = writingRunner(calls, async (call) => {
      const filled = await git(call.cwd, ['credential', 'fill'], `url=${ORIGIN}\n\n`);
      // an agent that prints what git was given: the log shows it redacted
      return { stopReason: 'end_turn', last: `git was given ${filled.out}`, session: 's1' };
    });
    const e = await engine({ clone: c, runner });
    try {
      await e.put('/v1/setup/secrets/GH_PUSH', { value: TOKEN });
      const check = await e.post('/v1/check', { repo: 'demo', plan: startBody(c.base).plan, bindings: [] });
      expect((check.body as { push?: unknown }).push).toEqual({ origin: 'https://me@example.invalid/me/app.git', host: 'https://example.invalid', secrets: [{ name: 'GH_PUSH', reach: 'every repository its owner can reach' }] });
      // what a client says the origin is, the engine replaces with its own reading
      const r = await e.send(command('start', 'r1', startBody(c.base, undefined, { push: { secret: 'GH_PUSH', origin: 'https://evil.invalid/x.git' } })));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await settled(e, 'r1');
      const log = await events(e, 'r1');
      const started = log[0];
      if (started?.type !== 'RunStarted') throw new Error('no RunStarted');
      expect(started.push).toEqual({ secret: 'GH_PUSH', origin: 'https://me@example.invalid/me/app.git' });
      const turn = log.find((x) => x.type === 'EffectDone' && x.result.kind === 'turn');
      expect(JSON.stringify(turn)).toContain('password=[secret GH_PUSH]');
      expect(JSON.stringify(log)).not.toContain(TOKEN);
      expect(JSON.stringify(log)).not.toContain('old-token');
      // the agent's process never inherits it; the call names it to withhold, never its value
      expect(calls[0]?.withheld).toEqual(['GH_PUSH']);
      expect(JSON.stringify({ ...calls[0], ctx: undefined })).not.toContain(TOKEN);
    } finally {
      await e.close();
    }
  });

  it('with no grant there is no credential: git fails in its own words', async () => {
    const c = clone();
    sh(c.dir, 'remote', 'add', 'origin', ORIGIN);
    const said: string[] = [];
    const runner = writingRunner([], async (call) => {
      const filled = await git(call.cwd, ['credential', 'fill'], `url=${ORIGIN}\n\n`);
      said.push(filled.ok ? filled.out : filled.err);
      return { stopReason: 'end_turn', last: 'Done.', session: 's1' };
    });
    const e = await engine({ clone: c, runner });
    try {
      await e.put('/v1/setup/secrets/GH_PUSH', { value: TOKEN });
      expect((await e.send(command('start', 'r1', startBody(c.base)))).status).toBe(200);
      await settled(e, 'r1');
      expect(said).toEqual([expect.stringContaining('terminal prompts disabled')]);
      const started = (await events(e, 'r1'))[0];
      expect(started?.type === 'RunStarted' ? started.push : 'not started').toBeUndefined();
    } finally {
      await e.close();
    }
  });

  it("a step's push lands on the origin; the person's repository gets only the run branch's mirror", async () => {
    const c = clone();
    const host = tmp('fb-host-');
    sh(host, 'init', '--bare', '-q');
    sh(c.dir, 'remote', 'add', 'origin', host);
    const pushed: string[] = [];
    const runner = writingRunner([], async (call) => {
      sh(call.cwd, 'add', '-A');
      sh(call.cwd, 'commit', '-qm', 'the step');
      const r = await git(call.cwd, ['push', '-u', 'origin', 'HEAD:refs/heads/feature-x']);
      pushed.push(r.ok ? 'pushed' : r.err);
      return { stopReason: 'end_turn', last: 'Done.', session: 's1' };
    });
    const e = await engine({ clone: c, runner });
    try {
      const check = await e.post('/v1/check', { repo: 'demo', plan: startBody(c.base).plan, bindings: [] });
      // a local path: git asks no credential for it, so there is nothing to grant
      expect((check.body as { push?: unknown }).push).toEqual({ origin: host, secrets: [] });
      expect((await e.send(command('start', 'r1', startBody(c.base, undefined, { place: { repo: 'demo', base: c.base, branch: 'flowbench/run-1' } })))).status).toBe(200);
      await settled(e, 'r1');
      expect(pushed).toEqual(['pushed']);
      expect(sh(host, 'rev-parse', 'refs/heads/feature-x').trim()).toBe(sh(c.dir, 'rev-parse', 'refs/heads/flowbench/run-1').trim());
      expect(sh(c.dir, 'branch', '--list', 'feature-x').trim()).toBe('');
    } finally {
      await e.close();
    }
  });

  it('refuses a grant with nowhere to go, one git never asks for, and one the machine has no value for, each saying how to start', async () => {
    const c = clone();
    const e = await engine({ clone: c });
    try {
      // no origin: no remote in the clone, and nothing to grant
      const none = await e.post('/v1/check', { repo: 'demo', plan: startBody(c.base).plan, bindings: [] });
      expect((none.body as { push?: unknown }).push).toBeUndefined();
      const noOrigin = await e.send(command('start', 'r1', startBody(c.base, undefined, { push: { secret: 'GH_PUSH' } })));
      expect(noOrigin.body).toMatchObject({ code: 'refused', message: expect.stringContaining('demo has no origin, so a push from the run has nowhere to go') as string });
      sh(c.dir, 'remote', 'add', 'origin', 'git@example.invalid:me/app.git');
      const ssh = await e.send(command('start', 'r2', startBody(c.base, undefined, { push: { secret: 'GH_PUSH' } })));
      expect(ssh.body).toMatchObject({ code: 'refused', message: expect.stringContaining('git asks no credential for git@example.invalid:me/app.git') as string });
      sh(c.dir, 'remote', 'set-url', 'origin', ORIGIN);
      const unset = await e.send(command('start', 'r3', startBody(c.base, undefined, { push: { secret: 'GH_PUSH' } })));
      expect(unset.body).toMatchObject({ code: 'refused', message: expect.stringContaining('This machine has no value for GH_PUSH') as string });
      expect((await e.get('/v1/runs')).body).toMatchObject({ runs: [] });
    } finally {
      await e.close();
    }
  });
});
