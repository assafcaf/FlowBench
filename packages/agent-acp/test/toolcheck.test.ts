import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkKey, checkServer, ToolChecks, unusable, type CheckServer } from '../src/index.js';

const MOCK = fileURLToPath(new URL('../../testkit/src/mcp/mock-server.mjs', import.meta.url));
const o = { cwd: process.cwd(), env: { PATH: process.env['PATH'] ?? '' }, deadlineMs: 10_000 };

/** A mock HTTP MCP server on a free port; resolves its URL once it listens. */
function httpServer(token?: string): Promise<{ url: string; proc: ChildProcess }> {
  const proc = spawn(process.execPath, [MOCK, '--http', '0', ...(token !== undefined ? ['--token', token] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    proc.stdout.on('data', (d: Buffer) => {
      const m = /listening (\d+)/u.exec(d.toString('utf8'));
      if (m?.[1] !== undefined) resolve({ url: `http://127.0.0.1:${m[1]}/mcp`, proc });
    });
    proc.on('error', reject);
  });
}

describe('a tool server checked as an MCP client (P7-3)', () => {
  let open: { url: string; proc: ChildProcess };
  let locked: { url: string; proc: ChildProcess };
  beforeAll(async () => {
    open = await httpServer();
    locked = await httpServer('s3cr3t');
  });
  afterAll(() => {
    open.proc.kill();
    locked.proc.kill();
  });

  it('lists the tools of a server that answers, over stdio and HTTP', async () => {
    expect(await checkServer({ name: 'tracker', command: process.execPath, args: [MOCK], env: [] }, o)).toEqual({ state: 'reachable', tools: 1 });
    expect(await checkServer({ type: 'http', name: 'tracker', url: open.url, headers: [] }, o)).toEqual({ state: 'reachable', tools: 1 });
    expect(await checkServer({ type: 'http', name: 'tracker', url: locked.url, headers: [{ name: 'Authorization', value: 'Bearer s3cr3t' }] }, o)).toEqual({ state: 'reachable', tools: 1 });
  });

  it('says a server that answers 401 needs a sign-in, and one that cannot be reached or exits is unreachable', async () => {
    expect(await checkServer({ type: 'http', name: 'tracker', url: locked.url, headers: [{ name: 'Authorization', value: 'Bearer wrong' }] }, o)).toEqual({ state: 'needs-sign-in', reason: 'it answers HTTP 401 without a sign-in it takes' });
    expect(await checkServer({ type: 'http', name: 'tracker', url: 'http://127.0.0.1:9/mcp', headers: [] }, o)).toMatchObject({ state: 'unreachable' });
    expect(await checkServer({ name: 'tracker', command: process.execPath, args: [MOCK, '--exit'], env: [] }, o)).toMatchObject({ state: 'unreachable' });
    expect(await checkServer({ name: 'tracker', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: [] }, { ...o, deadlineMs: 200 })).toEqual({ state: 'unreachable', reason: 'it did not answer within 200 ms' });
    expect(await checkServer({ type: 'sse', name: 'tracker', url: locked.url, headers: [] }, o)).toMatchObject({ state: 'unchecked', reason: expect.stringContaining('this server\'s transport can\'t be checked') as string });
    // a server reached by a transport there is no client for here (ACP's own, through the agent)
    expect(await checkServer({ type: 'acp', name: 'tracker', id: 'x' } as never, o)).toEqual({ state: 'unreachable', reason: 'it is reached by a transport FlowBench cannot check' });
  });

  it('keeps a check for its window, shares one that runs, and checks again when it is older or asked fresh', async () => {
    let now = 1_000;
    let calls = 0;
    const check: CheckServer = () => {
      calls += 1;
      return Promise.resolve({ state: 'reachable', tools: calls });
    };
    const checks = new ToolChecks({ check, now: () => now, cwd: '/', env: {}, keepMs: 100 });
    const spec = { name: 'tracker', command: 'tracker-mcp', args: [], env: [] };
    expect(checks.keptFor(spec)).toBeUndefined();
    const [a, b] = await Promise.all([checks.check(spec), checks.check(spec)]);
    expect([a.tools, b.tools, calls]).toEqual([1, 1, 1]);
    now += 100;
    expect((await checks.check(spec)).tools).toBe(1);
    expect(checks.keptFor(spec)?.at).toBe(1_000);
    now += 1;
    expect(checks.keptFor(spec)).toBeUndefined();
    expect((await checks.check(spec)).tools).toBe(2);
    expect((await checks.check(spec, true)).tools).toBe(3);
    // the same server with another token is another check; the key holds no value in the clear
    expect(checkKey({ ...spec, env: [{ name: 'T', value: 'a' }] })).not.toBe(checkKey({ ...spec, env: [{ name: 'T', value: 'b' }] }));
    expect(checkKey({ ...spec, env: [{ name: 'T', value: 'a-secret' }] })).not.toContain('a-secret');
  });

  it('names the server and what to do when it cannot serve', () => {
    expect(unusable('tracker', { state: 'needs-sign-in', reason: 'it answers HTTP 401', at: 0 }).message).toBe('The tool server "tracker" isn\'t usable: it needs a sign-in (it answers HTTP 401). Set its token in Settings › Runs (a server that signs in another way, such as OAuth, can\'t be used by runs yet), then Retry.');
    expect(unusable('tracker', { state: 'unreachable', at: 0 }).message).toBe('The tool server "tracker" isn\'t usable: it cannot be reached (no reason given). Check that it runs and its address, then Retry.');
  });
});
