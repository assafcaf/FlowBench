/**
 * What every service must do, whatever it owns (services doc: "The handshake" and "Ready to
 * deploy"). Each service that is bound in sut.ts (`starters`) runs this whole suite, started as it
 * would be on a server: configuration from the environment only, data under its own folder only.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ROOT } from '../support/plans.js';
import { SERVICES, contracts, missing, needed, starters, type ServiceHandle } from '../sut.js';

const ERROR_CODES = contracts?.ERROR_CODES ?? ['conflict', 'not_found', 'refused', 'invalid', 'incompatible', 'unavailable'];
const running: ServiceHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of running.splice(0)) await h.stop().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const dataDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'fb-svc-'));
  dirs.push(d);
  return d;
};
/** What git sees changed in the source tree: a service must write nothing next to its code. */
const sourceTree = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8' });

for (const name of SERVICES) {
  const start = starters[name];
  describe.skipIf(!start)(`service ${name}${start ? '' : ` (${missing(`@flowbench/${name} start`)})`}`, () => {
    const up = async (dir = dataDir()) => {
      const h = await needed(start, `${name} start`)({ env: { FLOWBENCH_DATA_DIR: dir }, dataDir: dir });
      running.push(h);
      return h;
    };

    it('answers live and ready once started', async () => {
      const h = await up();
      expect(await h.live()).toBe(true);
      expect(await h.ready()).toBe(true);
    });

    it('hello with its own major version is welcomed with the version it speaks', async () => {
      const c = await (await up()).client({ client: 'test' });
      const a = await c.hello({ service: name, contract: `${name}/1`, client: 'test', capabilities: [] });
      expect(a.ok).toBe(true);
      expect(a.contract).toMatch(new RegExp(`^${name}/1\\.\\d+$`));
    });

    it('hello with a major version it does not speak is refused as incompatible, naming what it speaks', async () => {
      const c = await (await up()).client({ client: 'test' });
      const a = await c.hello({ service: name, contract: `${name}/99`, client: 'test', capabilities: [] });
      expect(a.ok).toBe(false);
      expect(a.error?.code).toBe('incompatible');
      expect(a.supported?.length).toBeGreaterThan(0);
      for (const v of a.supported ?? []) expect(v).toMatch(new RegExp(`^${name}/\\d+`));
    });

    it('hello meant for another service is not welcomed', async () => {
      const other = needed(SERVICES.find((s) => s !== name), 'another service');
      const c = await (await up()).client({ client: 'test' });
      expect((await c.hello({ service: other, contract: `${other}/1`, client: 'test', capabilities: [] })).ok).toBe(false);
    });

    it('a request it does not know fails in the one error shape, in plain words', async () => {
      const c = await (await up()).client({ client: 'test' });
      await c.hello({ service: name, contract: `${name}/1`, client: 'test', capabilities: [] });
      const r = await c.call({ type: `${name}.noSuchThing`, body: {}, idempotencyKey: 'k1', by: { client: 'test' } });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(ERROR_CODES).toContain(r.error.code);
      expect(r.error.message.trim().length).toBeGreaterThan(0);
      expect(typeof r.error.retryable).toBe('boolean');
    });

    it('events of a stream nobody wrote are empty, never an error the client must special-case', async () => {
      const c = await (await up()).client({ client: 'test' });
      await c.hello({ service: name, contract: `${name}/1`, client: 'test', capabilities: [] });
      expect(await c.events('no-such-stream', 0)).toEqual([]);
    });

    it('restarts on the same data folder and is ready again (stateless process)', async () => {
      const dir = dataDir();
      const a = await up(dir);
      await a.stop();
      running.splice(running.indexOf(a), 1);
      const b = await up(dir);
      expect(await b.ready()).toBe(true);
    });

    it('two copies on the same data folder both serve (it can run as two copies)', async () => {
      const dir = dataDir();
      const [a, b] = [await up(dir), await up(dir)];
      expect(await a.ready()).toBe(true);
      expect(await b.ready()).toBe(true);
    });

    it('writes its data only under the folder it is given, never next to its code', async () => {
      const before = sourceTree();
      const dir = dataDir();
      const h = await up(dir);
      const c = await h.client({ client: 'test' });
      await c.hello({ service: name, contract: `${name}/1`, client: 'test', capabilities: [] });
      await h.stop();
      running.splice(running.indexOf(h), 1);
      expect(sourceTree()).toBe(before);
      expect(readdirSync(dir).length, 'its database is in the data folder').toBeGreaterThan(0);
    });

    it('logs are structured: one JSON object per line, each with a time and a level', async () => {
      const h = await up();
      const c = await h.client({ client: 'test' });
      await c.hello({ service: name, contract: `${name}/1`, client: 'test', capabilities: [] });
      const logs = h.logs();
      expect(logs.length).toBeGreaterThan(0);
      for (const l of logs) {
        expect(typeof l).toBe('object');
        // field names proposed to the engine thread (the doc names no fields): `time` ISO-8601, `level`
        expect(Date.parse(String(l['time'])), JSON.stringify(l)).not.toBeNaN();
        expect(['debug', 'info', 'warn', 'error'], JSON.stringify(l)).toContain(l['level']);
      }
    });
  });
}
