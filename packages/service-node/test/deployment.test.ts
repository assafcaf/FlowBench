import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_VERSION, deploymentOf, deploymentProblem, refuseOldSetup, refusedReadiness, serveRefusal, signalled } from '../src/deployment.js';

describe('the deployment shape is a versioned contract (ADR-0055 item 5)', () => {
  it('DP1: off containers nothing is checked; the setup this code expects serves', () => {
    expect(deploymentProblem({})).toBeUndefined();
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: String(DEPLOYMENT_VERSION) })).toBeUndefined();
  });

  it('DP2: an older setup, a container from before the rule, a newer setup and a bad value each say what to do', () => {
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: '1' }, 2)).toBe('FlowBench was updated but started with its old setup (deployment 1, this code needs 2): run npm run docker:dev (or npm run docker:up) again.');
    // a FlowBench image always sets FLOWBENCH_OWN; a compose file from before the rule sets no deployment
    expect(deploymentProblem({ FLOWBENCH_OWN: '/data/engine' }, 1)).toMatch(/^FlowBench was updated but started with its old setup \(deployment 0, this code needs 1\)/);
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: '3' }, 2)).toMatch(/newer than this service's code .*Run npm run docker:up \(or npm run docker:dev\) again, which builds the images\.$/);
    expect(deploymentProblem({ FLOWBENCH_DEPLOYMENT: 'x' }, 2)).toMatch(/^FLOWBENCH_DEPLOYMENT is "x", not a deployment version/);
  });

  it('DP3: the build commit is read when named, never "unknown"', () => {
    expect(deploymentOf({ FLOWBENCH_COMMIT: 'abc' }).build).toBe('abc');
    expect(deploymentOf({ FLOWBENCH_COMMIT: 'unknown' }).build).toBeUndefined();
    expect(deploymentOf({}).build).toBeUndefined();
    expect(refusedReadiness('engine', '0.1.0', 'why', 'abc')).toEqual({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'deployment', ok: false, reason: 'why' }], build: 'abc' });
  });

  it('DP4: a refusing service is alive, not ready with the reason, and refuses every other request with the same words', async () => {
    const server = await serveRefusal({ service: 'engine', version: '0.1.0', reason: 'Start again.', build: undefined, host: '127.0.0.1', port: 0 });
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
      expect(await call.json()).toEqual({ code: 'unavailable', message: 'Start again.', retryable: false });
      const page = await fetch(`${url}/`, { headers: { accept: 'text/html' } });
      expect(page.status).toBe(503);
      expect(await page.text()).toContain('<p>Start again.</p>');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('DP5: a composition root refuses on an old setup, on its configured port, until it is stopped; the right setup starts the service', async () => {
    const logged: string[] = [];
    let saidIt = (): void => undefined;
    const said = new Promise<void>((r) => (saidIt = r));
    const base = { service: 'engine', version: '0.1.0', prefix: 'FLOWBENCH_ENGINE_', host: '127.0.0.1', port: 1, log: (w: string) => { logged.push(w); saidIt(); } };
    expect(await refuseOldSetup({ ...base, env: { FLOWBENCH_DEPLOYMENT: String(DEPLOYMENT_VERSION) } })).toBe(false);
    let stop = (): void => undefined;
    const until = new Promise<void>((r) => (stop = r));
    // the port comes from the service's own setting (0: any free one), not the default
    const refusing = refuseOldSetup({ ...base, env: { FLOWBENCH_DEPLOYMENT: '0', FLOWBENCH_ENGINE_PORT: '0', FLOWBENCH_COMMIT: 'abc' }, until });
    await said;
    expect(logged).toEqual([expect.stringMatching(/^FlowBench was updated but started with its old setup/) as string]);
    stop();
    expect(await refusing).toBe(true);
  });

  it('DP6: the refusal page escapes the reason; a port in use is an error; a signal stops the refusal', async () => {
    const one = await serveRefusal({ service: 'web', version: '0.1.0', reason: 'a <b> & "c"', build: undefined, host: '127.0.0.1', port: 0 });
    const address = one.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      expect(await (await fetch(`http://127.0.0.1:${String(address.port)}/`, { headers: { accept: 'text/html' } })).text()).toContain('<p>a &lt;b&gt; &amp; &quot;c&quot;</p>');
      await expect(serveRefusal({ service: 'web', version: '0.1.0', reason: 'x', build: undefined, host: '127.0.0.1', port: address.port })).rejects.toThrow(/EADDRINUSE/);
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
