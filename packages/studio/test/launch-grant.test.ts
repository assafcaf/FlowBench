/**
 * ADR-0033 (GW14): off this machine, the studio answers only the Run dialog's routes, and only with
 * a launch grant signed with its key, for exactly that request, for the person it acts as. A grant
 * never adds a folder, and the list it answers offers none.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { mintLaunchGrant } from '@flowbench/service-node';
import { afterAll, describe, expect, it } from 'vitest';
import { ADD_REPO_HOW, agentOf, claudeMiddleware, configStore, createRepos, createRunManager, realPath, type LaunchGrants } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-grant-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
const KEY = 'k'.repeat(43);
const T = Date.UTC(2026, 11, 3, 12);

function middleware() {
  const folder = join(TMP, 'repo');
  mkdirSync(folder, { recursive: true });
  const runs = createRunManager({ readDirs: [folder], agent: () => ({ agent: agentOf('claude')! }) });
  const grants: LaunchGrants = { key: () => Promise.resolve(KEY), person: () => Promise.resolve('assaf'), now: () => T };
  return claudeMiddleware({ readDirs: [folder], config: configStore(join(TMP, 'cfg')), runs, repos: createRepos(runs, { pick: () => Promise.resolve(undefined) }), grants });
}

/** One request from another machine; its status and JSON answer. */
async function ask(m: ReturnType<typeof middleware>, method: string, url: string, grant?: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    url,
    method,
    headers: { 'content-type': 'application/json', ...(grant !== undefined ? { 'flowbench-launch-grant': grant } : {}) },
    socket: { remoteAddress: '172.18.0.5' },
  }) as unknown as IncomingMessage;
  let text = '';
  const res = { statusCode: 0, setHeader: () => undefined, end: (t: string) => (text = t) } as unknown as ServerResponse & { statusCode: number };
  await m(req, res, () => undefined);
  return { status: res.statusCode, body: JSON.parse(text) as Record<string, unknown> };
}

const grant = (person: string, method: string, path: string, at = T) => mintLaunchGrant(KEY, { person, method, path }, at);

describe('the studio off this machine (ADR-0033)', () => {
  it('serves the repository list with a grant for that request, and offers no adding', async () => {
    const m = middleware();
    const r = await ask(m, 'GET', '/__flowbench/claude/runs/folders', grant('assaf', 'GET', '/runs/folders'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body['folders']).toHaveLength(1);
    expect(r.body).not.toHaveProperty('canAdd');
    expect(r.body).not.toHaveProperty('place');
    // it says how a repository is added here instead (this server's own words)
    expect(r.body['addHow']).toBe(ADD_REPO_HOW);
    // asked directly from off the machine, adding answers that nothing can be added here
    expect(await ask(m, 'GET', '/__flowbench/claude/runs/folders/adding')).toEqual({ status: 200, body: { ok: true } });
  });

  it('refuses no grant, another request\'s, an ended one, another person\'s, and any route but the Run dialog\'s', async () => {
    const m = middleware();
    const at = '/__flowbench/claude/runs/folders';
    expect(await ask(m, 'GET', at)).toEqual({ status: 403, body: { ok: false, error: 'The agent panel only answers this machine.' } });
    expect((await ask(m, 'GET', at, grant('assaf', 'GET', '/runs/folders?project=x'))).body['error']).toBe('The grant was made for another request.');
    expect((await ask(m, 'GET', at, grant('assaf', 'GET', '/runs/folders', T - 120_000))).body['error']).toBe('The grant has ended. Try again.');
    expect((await ask(m, 'GET', at, grant('dana', 'GET', '/runs/folders'))).body['error']).toBe('This server prepares runs for assaf only.');
    expect((await ask(m, 'POST', '/__flowbench/claude/runs/folders/add', grant('assaf', 'POST', '/runs/folders/add'), {})).body['error']).toBe('A launch grant reaches only the Run dialog.');
    expect((await ask(m, 'PUT', '/__flowbench/claude/config', grant('assaf', 'PUT', '/config'), {})).status).toBe(403);
  });
});
