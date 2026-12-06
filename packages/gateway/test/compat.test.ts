/**
 * ADR-0055 at the Gateway: it reads the engine's and the Assistant's answers tolerantly (a field a
 * newer minor added is dropped), and its readiness checks compare the contracts each names on
 * /readyz, naming another major in plain words, with what to restart.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ASSISTANT_CONTRACT, ENGINE_API_CONTRACT, ENGINE_CONTRACT } from '@flowbench/contracts';
import { urlOf } from '@flowbench/service-node';
import { describe, expect, it } from 'vitest';
import { EngineClient } from '../src/index.js';
import { probeService } from '../src/probe.js';

async function serve(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: urlOf(server.address()),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body));
};
const readyz = (contracts: string[] | undefined, ready = true) => ({ service: 'engine', version: '0.2.0', ready, checks: [], ...(contracts ? { contracts } : {}), newer: 'a field a later minor added' });

describe('the Gateway reads answers tolerantly (ADR-0055)', () => {
  it('an engine answer with a field a newer engine added is read, without it; a command answer too', async () => {
    const e = await serve((req, res) => {
      if (req.url === '/v1/agent') json(res, 200, { target: 'claude-code', harnesses: ['claude-code'], signIn: [{ harness: 'claude-code', state: 'unknown', since: 'later' }], fromTheFuture: 1 });
      else json(res, 404, { code: 'not_found', message: 'No such thing.', retryable: false, hint: 'a field a later minor added' });
    });
    try {
      const engine = new EngineClient(e.url, 'token');
      expect(await engine.agent()).toEqual({ ok: true, value: { target: 'claude-code', harnesses: ['claude-code'] } });
      expect(await engine.files('run-1', { path: '' })).toEqual({ ok: false, error: { code: 'not_found', message: 'No such thing.', retryable: false } });
    } finally {
      await e.close();
    }
  });
});

describe('an engine answer the Gateway cannot read (ADR-0055)', () => {
  it('from an engine of another major is said in plain words; from the same major it is the engine\'s fault', async () => {
    for (const [speaks, want] of [
      ['engine-api/2.0', { code: 'incompatible', message: 'The Gateway speaks engine-api 1, the engine speaks 2: restart the Gateway so both run the same FlowBench version.' }],
      [ENGINE_API_CONTRACT, { code: 'unavailable', message: expect.stringMatching(/answered its agent with something engine-api\/1\.\d+ does not allow: target:/) as string }],
    ] as const) {
      const e = await serve((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'flowbench-contract': speaks }).end(JSON.stringify({ harnesses: ['claude-code'] }));
      });
      try {
        const r = await new EngineClient(e.url, 'token').agent();
        expect(r.ok ? undefined : r.error).toMatchObject(want);
      } finally {
        await e.close();
      }
    }
  });
});

describe('readiness compares contracts on every check (ADR-0055)', () => {
  const at = async (body: unknown, status = 200): Promise<{ url: string; probe: (wants: string[]) => ReturnType<typeof probeService>; close: () => Promise<void> }> => {
    const s = await serve((_req, res) => {
      json(res, status, body);
    });
    return { url: s.url, probe: (wants) => probeService('engine', s.url, wants), close: s.close };
  };

  it('is ready when the engine speaks the same majors at a minor at least the Gateway\'s', async () => {
    const s = await at(readyz(['engine-api/1.99', 'engine/1.99']));
    try {
      expect(await s.probe([ENGINE_API_CONTRACT, ENGINE_CONTRACT])).toEqual({ name: 'engine', ok: true });
    } finally {
      await s.close();
    }
  });

  it('names another major, or an older minor, in plain words with what to restart', async () => {
    const newer = await at(readyz(['engine-api/2.0', 'engine/1.0']));
    const older = await at(readyz(['engine-api/1.0', 'engine/1.0']));
    try {
      expect(await newer.probe(['engine-api/1.6'])).toEqual({ name: 'engine', ok: false, reason: 'The Gateway speaks engine-api 1, the engine speaks 2: restart the Gateway so both run the same FlowBench version.' });
      expect(await older.probe(['engine-api/1.6'])).toEqual({ name: 'engine', ok: false, reason: 'The Gateway needs engine-api 1.6, the engine speaks 1.0: restart the engine so both run the same FlowBench version.' });
    } finally {
      await newer.close();
      await older.close();
    }
  });

  it('an engine from before ADR-0055 names no contracts and is judged by its readiness alone; one that is down or not ready says so', async () => {
    const before = await at(readyz(undefined));
    const notReady = await at(readyz([ENGINE_API_CONTRACT], false), 503);
    const notJson = await at('<html>', 503);
    try {
      expect(await before.probe([ENGINE_API_CONTRACT])).toEqual({ name: 'engine', ok: true });
      expect(await notReady.probe([ENGINE_API_CONTRACT])).toEqual({ name: 'engine', ok: false, reason: expect.stringMatching(/^The engine at http:\/\/127\.0\.0\.1:\d+ is not ready \(HTTP 503\)\.$/) as string });
      expect(await notJson.probe([ENGINE_API_CONTRACT])).toMatchObject({ ok: false, reason: expect.stringContaining('is not ready (HTTP 503)') as string });
    } finally {
      await before.close();
      await notReady.close();
      await notJson.close();
    }
    expect(await probeService('assistant', 'http://127.0.0.1:1', [ASSISTANT_CONTRACT])).toMatchObject({ name: 'assistant', ok: false, reason: expect.stringMatching(/^The Assistant at http:\/\/127\.0\.0\.1:1 does not answer/) as string });
  });

  it('a service that is not ready says why in its own words; code from another commit than the Gateway\'s is named (ADR-0055 item 5)', async () => {
    const refusing = await at({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'deployment', ok: false, reason: 'FlowBench was updated but started with its old setup: run npm run docker:dev again.' }] }, 503);
    const other = await at({ ...readyz([ENGINE_API_CONTRACT]), build: 'a'.repeat(40) });
    // dev mode: the image is older, the synced code is the Gateway's
    const synced = await at({ ...readyz([ENGINE_API_CONTRACT]), build: 'a'.repeat(40), image: 'a'.repeat(40), code: 'b'.repeat(40) });
    try {
      expect(await refusing.probe([ENGINE_API_CONTRACT])).toEqual({ name: 'engine', ok: false, reason: 'The engine is not ready: FlowBench was updated but started with its old setup: run npm run docker:dev again.' });
      // a reader of the older answer (build only) compares that
      expect(await probeService('engine', other.url, [ENGINE_API_CONTRACT], { image: 'b'.repeat(40), code: 'b'.repeat(40) })).toEqual({ name: 'engine', ok: false, reason: 'The engine runs code from aaaaaaa, the Gateway from bbbbbbb: run npm run update, so every service runs the same checkout.' });
      expect(await probeService('engine', other.url, [ENGINE_API_CONTRACT], { image: 'a'.repeat(40) })).toEqual({ name: 'engine', ok: true });
      // the same code in two images is no mix; another code is, whatever the images
      expect(await probeService('engine', synced.url, [ENGINE_API_CONTRACT], { image: 'c'.repeat(40), code: 'b'.repeat(40) })).toEqual({ name: 'engine', ok: true });
      expect(await probeService('engine', synced.url, [ENGINE_API_CONTRACT], { image: 'a'.repeat(40), code: 'a'.repeat(40) })).toMatchObject({ ok: false, reason: expect.stringContaining('runs code from bbbbbbb, the Gateway from aaaaaaa') as string });
      // off containers nobody names a build: nothing to compare
      expect(await probeService('engine', other.url, [ENGINE_API_CONTRACT])).toEqual({ name: 'engine', ok: true });
    } finally {
      await refusing.close();
      await other.close();
      await synced.close();
    }
  });
});
