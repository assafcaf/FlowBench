import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GatewayRefusal, enginePreflight, engineStart, readRepos, sessionPerson } from '../src/start.js';
import { sessionKeeper } from '../src/door.js';

const AT = '2026-12-02T10:00:00.000Z';
const TMP = mkdtempSync(join(tmpdir(), 'fb-start-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

const git = (dir: string, ...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

function repo(name: string): { dir: string; head: string } {
  const dir = join(TMP, name);
  execFileSync('git', ['init', '-q', dir]);
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A Gateway as a fetch: sign-in gives s1, s2…; starts answer what `starts` says, in order. */
function gateway(starts: Array<{ status: number; json: unknown }>) {
  const calls: Call[] = [];
  let n = 0;
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, headers: init.headers as Record<string, string>, body });
    if (url.endsWith('/v1/sign-in')) {
      n++;
      return Promise.resolve(Response.json({ session: `s${String(n)}`, person: 'ana', expiresAt: AT }));
    }
    const a = starts.shift() ?? { status: 500, json: { code: 'unavailable', message: 'no more', retryable: true } };
    return Promise.resolve(Response.json(a.json, { status: a.status }));
  };
  return { fetch, calls };
}

const spec = (dir: string) => ({ dir, project: 'p1', version: 3, inputs: { request: 'tea' }, params: { lang: 'ts' }, bindings: [{ capability: 'tracker', servers: ['jira'] }] });

describe('FLOWBENCH_ENGINE_REPOS (readRepos)', () => {
  it('reads names to paths; nothing set is no repositories', () => {
    expect(readRepos(undefined)).toEqual({});
    expect(readRepos('  ')).toEqual({});
    expect(readRepos('{"shop":"/r/shop"}')).toEqual({ shop: '/r/shop' });
  });

  it('says what is wrong with it', () => {
    expect(() => readRepos('{shop')).toThrow(/not JSON/);
    expect(() => readRepos('["/r"]')).toThrow(/object of repository names/);
    expect(() => readRepos('null')).toThrow(/object of repository names/);
    expect(() => readRepos('{"shop":3}')).toThrow(/path of shop is not text/);
  });
});

describe('starting a run through the Gateway (engineStart)', () => {
  it('START1–3: names the repository as the engine knows it, its commit as base, a new run branch', async () => {
    const { dir, head } = repo('shop');
    const link = join(TMP, 'shop-link');
    symlinkSync(dir, link);
    const g = gateway([{ status: 200, json: { runId: 'run-1', seq: 1 } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { other: TMP, shop: link }, random: () => 'abcdef012345', key: () => 'k1', fetch: g.fetch });
    expect(await start({ ...spec(dir), workflow: 'main' })).toBe('run-1');
    const call = g.calls.find((c) => c.url === 'http://gw/v1/runs');
    // base: the commit id it is pinned to; baseRef: the branch that commit was taken from
    const baseRef = git(dir, 'symbolic-ref', '--short', 'HEAD');
    expect(call?.body).toEqual({ project: 'p1', version: 3, place: { repo: 'shop', base: head, baseRef, branch: 'flowbench/run-abcdef012345' }, inputs: { request: 'tea' }, params: { lang: 'ts' }, bindings: [{ capability: 'tracker', servers: ['jira'] }], workflow: 'main' });
    expect(call?.headers).toMatchObject({ authorization: 'Bearer s1', 'idempotency-key': 'k1' });
  });

  it('ADR-0048: starts from the commit the plan checked, with the dress the person chose', async () => {
    const { dir, head } = repo('planned');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'two');
    const g = gateway([{ status: 200, json: { runId: 'run-3', seq: 1 } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { planned: dir }, random: () => 'abcdef012345', key: () => 'k6', fetch: g.fetch });
    expect(await start({ ...spec(dir), base: head, dress: { set: { use_tracker: 'jira' }, replace: true } })).toBe('run-3');
    const body = g.calls.find((c) => c.url === 'http://gw/v1/runs')?.body as { place: { base: string }; dress: unknown };
    // the head moved since the plan: the run starts from the commit the plan checked, not from HEAD
    expect(body.place.base).toBe(head);
    expect(body.dress).toEqual({ set: { use_tracker: 'jira' }, replace: true });
  });

  it('ADR-0069: asks the Gateway for a set of trials and answers its first run', async () => {
    const { dir } = repo('trials');
    const g = gateway([{ status: 200, json: { runId: 'run-7', seq: 1, trials: { set: 'set-run-7', runs: ['run-7', 'run-8'] } } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { trials: dir }, random: () => 'abcdef012345', key: () => 'k8', fetch: g.fetch });
    expect(await start({ ...spec(dir), trials: 2 })).toBe('run-7');
    expect((g.calls.find((c) => c.url === 'http://gw/v1/runs')?.body as { trials?: number }).trials).toBe(2);
  });

  it('ADR-0059: a commit the plan picked names the branch it came from only when the plan says so', async () => {
    const { dir, head } = repo('picked');
    const g = gateway([{ status: 200, json: { runId: 'run-4', seq: 1 } }, { status: 200, json: { runId: 'run-5', seq: 1 } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { picked: dir }, random: () => 'abcdef012345', key: () => 'k7', fetch: g.fetch });
    // from another branch: its head, named
    await start({ ...spec(dir), base: head, baseRef: 'feature/x' });
    // from a past run's last commit: a commit, no branch, though one is checked out
    await start({ ...spec(dir), base: head });
    const places = g.calls.filter((c) => c.url === 'http://gw/v1/runs').map((c) => (c.body as { place: unknown }).place);
    expect(places).toEqual([
      { repo: 'picked', base: head, baseRef: 'feature/x', branch: 'flowbench/run-abcdef012345' },
      { repo: 'picked', base: head, branch: 'flowbench/run-abcdef012345' },
    ]);
  });

  it('on a detached HEAD the base names no branch', async () => {
    const { dir, head } = repo('detached');
    git(dir, 'checkout', '-q', '--detach');
    const g = gateway([{ status: 200, json: { runId: 'run-2', seq: 1 } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { d: dir }, random: () => 'abcdef012345', key: () => 'k2', fetch: g.fetch });
    expect(await start(spec(dir))).toBe('run-2');
    expect((g.calls.find((c) => c.url === 'http://gw/v1/runs')?.body as { place: unknown }).place).toEqual({ repo: 'd', base: head, branch: 'flowbench/run-abcdef012345' });
  });

  it('a session the Gateway forgot: signs in again once and sends the same start', async () => {
    const { dir } = repo('forgot');
    const g = gateway([
      { status: 401, json: { code: 'refused', message: 'Sign in again: no such session.', retryable: false } },
      { status: 200, json: { runId: 'run-2', seq: 1 } },
    ]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { forgot: dir }, random: () => '0'.repeat(12), key: () => 'k2', fetch: g.fetch });
    expect(await start(spec(dir))).toBe('run-2');
    const runs = g.calls.filter((c) => c.url === 'http://gw/v1/runs');
    expect(runs.map((c) => [c.headers['authorization'], c.headers['idempotency-key']])).toEqual([
      ['Bearer s1', 'k2'],
      ['Bearer s2', 'k2'],
    ]);
  });

  it('a preflight refusal carries its reason and details, which the Check acts on (ADR-0058, P7-2)', async () => {
    const { dir, head } = repo('kept');
    const details = { republish: 'plan-unreadable', problems: [{ message: 'v3 keeps a run plan in the format flowbench.runplan/v9.' }] };
    const g = gateway([{ status: 409, json: { code: 'refused', message: 'v3 of p1 keeps a run plan in a format this FlowBench cannot read.', retryable: false, details } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const pre = enginePreflight({ gateway: 'http://gw', keeper, repos: { kept: dir }, fetch: g.fetch });
    const e: unknown = await pre({ dir, project: 'p1', version: 3, at: head, bindings: [] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GatewayRefusal);
    expect((e as GatewayRefusal).message).toBe('v3 of p1 keeps a run plan in a format this FlowBench cannot read.');
    expect((e as GatewayRefusal).service).toMatchObject({ code: 'refused', details });
  });

  it('a refusal is thrown in the Gateway’s words; a folder the engine does not know, or without a commit, says so', async () => {
    const { dir } = repo('refused');
    const g = gateway([{ status: 409, json: { code: 'conflict', message: 'That version is not runnable.', retryable: false } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const empty = join(TMP, 'empty');
    execFileSync('git', ['init', '-q', empty]);
    const start = engineStart({ gateway: 'http://gw', keeper, repos: { refused: dir, empty, gone: join(TMP, 'nowhere') }, random: () => '1'.repeat(12), key: () => 'k3', fetch: g.fetch });
    await expect(start(spec(dir))).rejects.toThrow('That version is not runnable.');
    await expect(start(spec(join(TMP, 'unknown')))).rejects.toThrow(/does not know .*FLOWBENCH_ENGINE_REPOS/);
    await expect(start(spec(empty))).rejects.toThrow(/has no commit to start from/);
  });
});

describe('repositories from the repositories folder (ADR-0044)', () => {
  it('names a repository in the folder by its folder, read at the start, and an explicit name first', async () => {
    const root = join(TMP, 'root');
    execFileSync('git', ['init', '-q', join(root, 'placeholder')]);
    const g = gateway([
      { status: 200, json: { runId: 'run-a', seq: 1 } },
      { status: 200, json: { runId: 'run-b', seq: 1 } },
    ]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const start = engineStart({ gateway: 'http://gw', keeper, repos: {}, root, random: () => '2'.repeat(12), key: () => 'k4', fetch: g.fetch });
    // put there after the server started
    const { dir } = repo('root/shop');
    expect(await start(spec(dir))).toBe('run-a');
    const named = engineStart({ gateway: 'http://gw', keeper, repos: { 'org/shop': dir }, root, random: () => '3'.repeat(12), key: () => 'k5', fetch: g.fetch });
    expect(await named(spec(dir))).toBe('run-b');
    const places = g.calls.filter((c) => c.url === 'http://gw/v1/runs').map((c) => (c.body as { place: { repo: string } }).place.repo);
    expect(places).toEqual(['shop', 'org/shop']);
  });
});

describe('who this server acts as (sessionPerson, ADR-0033)', () => {
  it('asks the Gateway once and keeps the answer; a failed ask is asked again', async () => {
    let fail = true;
    const asked: string[] = [];
    const fetch = (url: string): Promise<Response> => {
      asked.push(url);
      if (url.endsWith('/v1/sign-in')) return Promise.resolve(Response.json({ session: 's1', person: 'ana', expiresAt: AT }));
      if (fail) {
        fail = false;
        return Promise.resolve(Response.json({ code: 'unavailable', message: 'down', retryable: true }, { status: 503 }));
      }
      return Promise.resolve(Response.json({ person: 'ana', expiresAt: AT }));
    };
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch });
    const person = sessionPerson({ gateway: 'http://gw', keeper, fetch });
    await expect(person()).rejects.toThrow('down');
    expect(await person()).toBe('ana');
    expect(await person()).toBe('ana');
    expect(asked.filter((u) => u.endsWith('/v1/me'))).toHaveLength(2);
  });
});

describe('the Gateway preflight (enginePreflight)', () => {
  const answer = { ok: true, commit: 'a'.repeat(40), problems: [], dress: { harness: { name: 'mini', version: '0.1.0', hash: 'h' }, files: [], conflicts: [], blockers: [] } };
  it('asks about the commit of the folder\'s repository, named as the engine knows it; writes nothing', async () => {
    const { dir, head } = repo('pre');
    const g = gateway([{ status: 200, json: answer }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    const preflight = enginePreflight({ gateway: 'http://gw', keeper, repos: { pre: dir }, fetch: g.fetch });
    expect(await preflight({ dir, project: 'p1', version: 3, workflow: 'main', at: head, bindings: [], dress: { replace: true } })).toEqual(answer);
    expect(g.calls.find((c) => c.url === 'http://gw/v1/runs/preflight')?.body).toEqual({ project: 'p1', version: 3, repo: 'pre', at: head, bindings: [], workflow: 'main', dress: { replace: true } });
    // no workflow and no dress: neither is sent
    const h = gateway([{ status: 200, json: answer }]);
    const bare = enginePreflight({ gateway: 'http://gw', keeper: sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: h.fetch }), repos: { pre: dir }, fetch: h.fetch });
    await bare({ dir, project: 'p1', version: 3, at: head, bindings: [] });
    expect(h.calls.find((c) => c.url === 'http://gw/v1/runs/preflight')?.body).toEqual({ project: 'p1', version: 3, repo: 'pre', at: head, bindings: [] });
  });

  it('a folder the engine does not know, or a refusal, is said in words', async () => {
    const { dir, head } = repo('pre-unknown');
    const g = gateway([{ status: 404, json: { code: 'not_found', message: 'p1 has no version 9.', retryable: false } }]);
    const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch: g.fetch });
    await expect(enginePreflight({ gateway: 'http://gw', keeper, repos: {}, fetch: g.fetch })({ dir, project: 'p1', version: 9, at: head, bindings: [] })).rejects.toThrow(/The engine does not know/);
    await expect(enginePreflight({ gateway: 'http://gw', keeper, repos: { x: dir }, fetch: g.fetch })({ dir, project: 'p1', version: 9, at: head, bindings: [] })).rejects.toThrow('p1 has no version 9.');
  });
});
