import { REASONS, UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_VERSION, buildOf, deploymentOf, deploymentProblem, checkSetup, pendingField, pendingRefusal, refusedReadiness, updatePending, serveRefusal, signalled } from '../src/deployment.js';

describe('the deployment shape is a versioned contract (ADR-0055 item 5)', () => {
  it('DP1: off containers nothing is checked; the setup this code expects serves', () => {
    expect(deploymentProblem({})).toBeUndefined();
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: String(DEPLOYMENT_VERSION) })).toBeUndefined();
  });

  it('DP2: an older setup, a container from before the rule, a newer setup and a bad value each say what to do', () => {
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: '1' }, 2)).toBe('FlowBench was updated but started with its old setup (deployment 1, this code needs 2): run npm run update in FlowBench\'s folder, which starts it again with the new setup.');
    // a FlowBench image always sets FLOWBENCH_OWN; a compose file from before the rule sets no deployment
    expect(deploymentProblem({ FLOWBENCH_OWN: '/data/engine' }, 1)).toMatch(/^FlowBench was updated but started with its old setup \(deployment 0, this code needs 1\)/);
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: '3' }, 2)).toMatch(/newer than this service's code .*Run npm run update in FlowBench's folder, which builds the images\.$/);
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: 'x' }, 2)).toMatch(/^FLOWBENCH_DEPLOYMENT is "x", not a deployment version/);
  });

  it('DP3: the build commit is read when named, never "unknown"', () => {
    expect(deploymentOf({ FLOWBENCH_COMMIT: 'abc' }).build).toBe('abc');
    expect(deploymentOf({ FLOWBENCH_COMMIT: 'unknown' }).build).toBeUndefined();
    expect(deploymentOf({}).build).toBeUndefined();
    expect(refusedReadiness('engine', '0.1.0', 'why', { image: 'abc', code: 'abc' })).toEqual({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'deployment', ok: false, reason: 'why' }], build: 'abc', image: 'abc', code: 'abc' });
  });

  it('DP7: names the code a process runs: the synced checkout\'s commit in dev, else the image\'s', () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    const files: Record<string, string> = { '/app/packages/.flowbench-code': `${b}\n`, '/bad': 'not a commit' };
    const read = (p: string): string => {
      const t = files[p];
      if (t === undefined) throw new Error('ENOENT');
      return t;
    };
    expect(buildOf({ FLOWBENCH_COMMIT: a }, read)).toEqual({ image: a, code: a });
    expect(buildOf({ FLOWBENCH_COMMIT: a, FLOWBENCH_CODE_FILE: '/app/packages/.flowbench-code' }, read)).toEqual({ image: a, code: b });
    expect(buildOf({ FLOWBENCH_COMMIT: a, FLOWBENCH_CODE_FILE: '/bad' }, read)).toEqual({ image: a, code: a });
    expect(buildOf({ FLOWBENCH_COMMIT: a, FLOWBENCH_CODE_FILE: '/missing' }, read)).toEqual({ image: a, code: a });
    expect(buildOf({ FLOWBENCH_CODE_FILE: '/app/packages/.flowbench-code' }, read)).toEqual({ code: b });
    expect(buildOf({})).toEqual({});
  });

  it('DP4: a refusing service is alive, not ready with the reason, and refuses every other request with the same words', async () => {
    const server = await serveRefusal({ service: 'engine', version: '0.1.0', reason: 'Start again.', build: {}, host: '127.0.0.1', port: 0 });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const url = `http://127.0.0.1:${String(address.port)}`;
    try {
      expect((await fetch(`${url}/livez`)).status).toBe(200);
      const ready = await fetch(`${url}/readyz`);
      expect(ready.status).toBe(503);
      expect(await ready.json()).toEqual({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'deployment', ok: false, reason: 'Start again.' }] });
      const call = await fetch(`${url}/v1/runs`, { method: 'POST' });
      expect(call.status).toBe(503);
      expect(await call.json()).toEqual({ code: 'unavailable', message: 'Start again.', retryable: false, reason: 'deployment' });
      const page = await fetch(`${url}/`, { headers: { accept: 'text/html' } });
      expect(page.status).toBe(503);
      expect(await page.text()).toContain('<p>Start again.</p>');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('DP5: under an older or newer setup a composition root starts and says an update waits (QA P16-1); a setup it cannot read is refused on its configured port until it is stopped', async () => {
    const logged: string[] = [];
    let saidIt = (): void => undefined;
    const said = new Promise<void>((r) => (saidIt = r));
    const base = { service: 'engine', version: '0.1.0', prefix: 'FLOWBENCH_ENGINE_', host: '127.0.0.1', port: 1, log: (w: string) => { logged.push(w); saidIt(); } };
    expect(await checkSetup({ ...base, env: { FLOWBENCH_DEPLOYMENT: String(DEPLOYMENT_VERSION) } })).toEqual({ pending: undefined });
    expect(await checkSetup({ ...base, env: {} })).toEqual({ pending: undefined });
    const old = await checkSetup({ ...base, env: { FLOWBENCH_DEPLOYMENT: '0' } });
    expect(old).toEqual({ pending: expect.stringMatching(/^FlowBench was updated but started with its old setup/) as string });
    expect(logged).toEqual([expect.stringMatching(/starts no new work\.$/u) as string]);
    expect(updatePending({ FLOWBENCH_DEPLOYMENT: String(DEPLOYMENT_VERSION + 1) })).toMatch(/newer than this service's code/u);
    logged.length = 0;
    let stop = (): void => undefined;
    const until = new Promise<void>((r) => (stop = r));
    // the port comes from the service's own setting (0: any free one), not the default
    const refusing = checkSetup({ ...base, env: { FLOWBENCH_DEPLOYMENT: 'two', FLOWBENCH_ENGINE_PORT: '0', FLOWBENCH_COMMIT: 'abc' }, until });
    await said;
    expect(logged).toEqual([expect.stringMatching(/is "two", not a deployment version/u) as string]);
    stop();
    expect(await refusing).toBe('refused');
  });

  it('DP8: while an update waits, new work is refused with its reason and the one line, and /readyz names it (QA P16-1)', () => {
    expect(pendingRefusal()).toEqual({ code: 'unavailable', message: UPDATE_PENDING, retryable: false, reason: REASONS.deploymentPending });
    expect(pendingField('deployment 2, this code needs 3')).toEqual({ pending: UPDATE_PENDING });
    expect(pendingField(undefined)).toEqual({});
  });

  it('DP6: the refusal page escapes the reason; a port in use is an error; a signal stops the refusal', async () => {
    const one = await serveRefusal({ service: 'web', version: '0.1.0', reason: 'a <b> & "c"', build: {}, host: '127.0.0.1', port: 0 });
    const address = one.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      expect(await (await fetch(`http://127.0.0.1:${String(address.port)}/`, { headers: { accept: 'text/html' } })).text()).toContain('<p>a &lt;b&gt; &amp; &quot;c&quot;</p>');
      await expect(serveRefusal({ service: 'web', version: '0.1.0', reason: 'x', build: {}, host: '127.0.0.1', port: address.port })).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await new Promise((r) => one.close(r));
    }
    const heard = new Map<string, () => void>();
    const stopped = signalled({ once: (event, listener) => heard.set(event, listener) });
    expect([...heard.keys()]).toEqual(['SIGTERM', 'SIGINT']);
    heard.get('SIGINT')?.();
    await expect(stopped).resolves.toBeUndefined();
  });
});
