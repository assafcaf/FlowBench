/**
 * The /runs routes that stay with the studio once runs are the engine's (docs/cutover-spec.md):
 * the folders a run may start in, the Run dialog's launch progress stream, and nothing else.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeMiddleware, configStore, createRunManager, realPath, type RunEvent } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-runs-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const MANIFEST = {
  format: 'flowbench.manifest/v1',
  harness: { name: 'feature', version: '0.1.0' },
  entries: [{ trigger: 'start', command: '/feature', skill: 'feature', workflow: 'main' }],
  workflows: [{ id: 'main', name: 'Feature', steps: [{ id: 'start', kind: 'trigger', name: 'Start', outputs: [{ port: 'request', artifact: 'request', path: '.work/runs/{run}/request.md' }] }] }],
};

let n = 0;
function setup() {
  const folder = join(TMP, `f${String(++n)}`);
  mkdirSync(join(folder, '.flowbench'), { recursive: true });
  writeFileSync(join(folder, '.flowbench', 'manifest.json'), JSON.stringify(MANIFEST));
  const streams = new Set<(e: RunEvent) => void>();
  const runs = createRunManager({ readDirs: [folder], streams });
  return { folder, runs, streams };
}

const until = async (f: () => boolean, ms = 3000) => {
  for (let i = 0; i < ms / 10; i++) {
    if (f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

describe('the /runs routes', () => {
  it('serves the folders and the launch stream; the old run routes are gone; posts must be JSON from this site', async () => {
    const s = setup();
    const mw = claudeMiddleware({ readDirs: [s.folder], config: configStore(join(TMP, 'cfg')), runs: s.runs });
    const server = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
      new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
        const rq = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
          let t = '';
          res.on('data', (c: Buffer) => (t += c.toString()));
          res.on('end', () => {
            let json: Record<string, unknown> = {};
            try {
              json = JSON.parse(t) as Record<string, unknown>;
            } catch {
              /* text */
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
        });
        rq.on('error', reject);
        rq.end(body === undefined ? undefined : JSON.stringify(body));
      });
    try {
      const f = await call('GET', '/__flowbench/claude/runs/folders');
      expect(f.json.folders).toEqual([
        { path: s.folder, name: basename(s.folder), dressed: true, git: { repo: false, dirty: 0 }, harness: { name: 'feature', version: '0.1.0' }, commands: [{ command: '/feature', skill: 'feature', workflow: 'main', workflowName: 'Feature', inputs: [{ port: 'request', artifact: 'request', path: '.work/runs/{run}/request.md', label: 'request' }] }] },
      ]);

      // the stream carries the launch progress the server broadcasts
      const events: RunEvent[] = [];
      const stream = request({ host: '127.0.0.1', port, method: 'GET', path: '/__flowbench/claude/runs/stream' }, (res) => {
        expect(res.headers['content-type']).toContain('text/event-stream');
        res.on('data', (c: Buffer) => {
          for (const m of c.toString().matchAll(/^data: (.*)$/gm)) events.push(JSON.parse(m[1] ?? '') as RunEvent);
        });
      });
      stream.end();
      await until(() => s.streams.size === 1);
      s.runs.broadcast({ type: 'launch', token: 't', step: { stage: 'check', state: 'running', text: '' } });
      await until(() => events.length === 1);
      expect(events[0]).toMatchObject({ type: 'launch', token: 't', step: { stage: 'check' } });
      stream.destroy();
      await until(() => s.streams.size === 0);

      // runs are read and steered through the Gateway now
      for (const [m, p] of [['GET', ''], ['POST', ''], ['GET', '/abc-run'], ['POST', '/abc-run/answer'], ['POST', '/abc-run/stop'], ['GET', '/abc-run/talks']] as const) {
        expect((await call(m, `/__flowbench/claude/runs${p}`, m === 'POST' ? {} : undefined)).status).toBe(404);
      }
      // a POST must be JSON and not cross-site
      expect(await call('POST', '/__flowbench/claude/runs/launch/plan', {}, { 'content-type': 'text/plain' })).toMatchObject({ status: 415, json: { ok: false, error: 'Send the request as application/json.' } });
      expect(await call('POST', '/__flowbench/claude/runs/launch/plan', {}, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).toMatchObject({ status: 403, json: { ok: false, error: 'Runs can only be changed from the FlowBench app.' } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('FLOW-76: lists the rows with no git asked, and answers each folder\'s git on its own', async () => {
    const plain = setup();
    const repo = join(TMP, `r${String(++n)}`);
    mkdirSync(repo);
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
    g('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a');
    const runs = createRunManager({ readDirs: [plain.folder, repo], streams: new Set() });
    const mw = claudeMiddleware({ readDirs: [plain.folder, repo], config: configStore(join(TMP, 'cfg3')), runs });
    const ask = async (path: string): Promise<{ code: number; body: Record<string, unknown> }> => {
      let body = '';
      const res = { statusCode: 0, setHeader: () => undefined, end: (t: string) => (body = t) } as unknown as ServerResponse & { statusCode: number };
      await mw({ url: path, method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage, res, () => undefined);
      return { code: res.statusCode, body: JSON.parse(body) as Record<string, unknown> };
    };
    // the rows: names, manifests and commands, no git
    const rows = await ask('/__flowbench/claude/runs/folders?git=later');
    expect(rows.code).toBe(200);
    expect((rows.body['folders'] as Array<Record<string, unknown>>).map((f) => [f['name'], 'git' in f, f['dressed']])).toEqual([
      [basename(plain.folder), false, true],
      [basename(repo), false, false],
    ]);
    // without it, the full rows older pages read
    expect((await ask('/__flowbench/claude/runs/folders')).body['folders']).toMatchObject([{ git: { repo: false, dirty: 0 } }, { git: { repo: true, branch: 'main', dirty: 1 } }]);
    // one folder's git, on its own
    expect(await ask(`/__flowbench/claude/runs/folders/state?folder=${encodeURIComponent(repo)}`)).toEqual({ code: 200, body: { ok: true, path: repo, git: { repo: true, branch: 'main', dirty: 1 } } });
    expect(await ask(`/__flowbench/claude/runs/folders/state?folder=${encodeURIComponent(plain.folder)}`)).toEqual({ code: 200, body: { ok: true, path: plain.folder, git: { repo: false, dirty: 0 } } });
    // a folder that is not on the list is refused, in plain words
    expect(await ask(`/__flowbench/claude/runs/folders/state?folder=${encodeURIComponent(TMP)}`)).toEqual({ code: 404, body: { ok: false, error: `${TMP} is not one of the folders a run may use.` } });
    expect(await ask('/__flowbench/claude/runs/folders/state')).toEqual({ code: 404, body: { ok: false, error: 'That folder is not one of the folders a run may use.' } });
  });

  it('answers only this machine', async () => {
    const m = claudeMiddleware({ readDirs: [], config: configStore(join(TMP, 'cfg2')), runs: setup().runs });
    let code = 0;
    const res = { statusCode: 0, setHeader: () => undefined, end: () => (code = res.statusCode) } as unknown as ServerResponse & { statusCode: number };
    await m({ url: '/__flowbench/claude/runs/folders', method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.7' } } as unknown as IncomingMessage, res, () => undefined);
    expect(code).toBe(403);
  });
});
