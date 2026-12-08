/**
 * GW14 (ADR-0033): the Run dialog's routes go to the launcher, each with a grant for that one
 * request and the person the Gateway proved; nothing else passes, and the answers come back as
 * the launcher sent them.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { LAUNCH_GRANT_HEADER } from '@flowbench/contracts';
import { checkLaunchGrant, urlOf } from '@flowbench/service-node';
import { afterEach, describe, expect, it } from 'vitest';
import { LauncherLink } from '../src/launcher.js';
import { world, type World } from './support.js';

const KEY = 'the-launch-key-of-thirty-two-characters!';
const servers: Server[] = [];
const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => {
      s.close(() => {
        r();
      });
    });
  }
});

interface Seen {
  method: string;
  url: string;
  grant: string | undefined;
  body: string;
}

/** A launcher under `/fb`: it records each request and answers by path. */
async function launcher(seen: Seen[]): Promise<string> {
  const s = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const g = req.headers[LAUNCH_GRANT_HEADER];
      seen.push({ method: req.method ?? '', url: req.url ?? '', grant: typeof g === 'string' ? g : undefined, body: Buffer.concat(chunks).toString('utf8') });
      if (req.url === '/fb/runs/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"type":"launch"}\n\n');
        return;
      }
      if (req.url === '/fb/runs/folders/remove') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, text: 'x'.repeat(5 * 1024 * 1024) }));
        return;
      }
      if (req.url === '/fb/runs/launch/plan') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        res.write(': open\n\n', () => {
          res.socket?.destroy();
        });
        return;
      }
      if (req.url === '/fb/elsewhere/runs/stream') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end('{"ok":false}');
        return;
      }
      if (req.url === '/fb/said/runs/stream') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end('{"ok":false,"error":"Runs can only be changed from the FlowBench app."}');
        return;
      }
      if (req.url === '/fb/runs/launch') {
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end('{"ok":false,"error":"The repo changed since you looked."}');
        return;
      }
      if (req.url?.startsWith('/fb/runs/folders/state?') === true) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, path: '/r/a b', git: { repo: true, branch: 'main', dirty: 0 } }));
        return;
      }
      if (req.url?.startsWith('/fb/runs/folders/clone/dismiss') === true) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('not json');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true,"folders":[]}');
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `${urlOf(s.address())}/fb`;
}

async function gw(url: string | undefined): Promise<{ w: World; s: string }> {
  const w = await world(url === undefined ? {} : { gateway: { launcher: { url, keyFile: '/unused' } }, launcherKey: KEY });
  worlds.push(w);
  return { w, s: await w.signIn('assaf') };
}

describe('the Run dialog through the Gateway (GW14)', () => {
  it('passes a Run dialog route on with a grant for that request and person, and its answer back as it is', async () => {
    const seen: Seen[] = [];
    const { w, s } = await gw(await launcher(seen));
    expect(await w.call('/v1/launch/folders?project=p1', { session: s })).toEqual({ status: 200, body: { ok: true, folders: [] } });
    expect(await w.call('/v1/launch/launch', { method: 'POST', session: s, body: { token: 't' } })).toEqual({ status: 409, body: { ok: false, error: 'The repo changed since you looked.' } });
    expect(seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /fb/runs/folders?project=p1', 'POST /fb/runs/launch']);
    expect(seen[1]?.body).toBe('{"token":"t"}');
    const g = checkLaunchGrant(KEY, seen[0]?.grant ?? '', { method: 'GET', path: '/runs/folders?project=p1' }, w.clock.t);
    expect(g).toEqual({ ok: true, person: 'assaf' });
    // the grant is for that request only
    expect(checkLaunchGrant(KEY, seen[0]?.grant ?? '', { method: 'GET', path: '/runs/folders' }, w.clock.t).ok).toBe(false);
  });

  it('FLOW-76: passes the rows with no git and one folder\'s git state on, each with its own grant', async () => {
    const seen: Seen[] = [];
    const { w, s } = await gw(await launcher(seen));
    expect(await w.call('/v1/launch/folders?git=later&project=p1', { session: s })).toEqual({ status: 200, body: { ok: true, folders: [] } });
    expect(await w.call('/v1/launch/folders/state?folder=%2Fr%2Fa%20b', { session: s })).toEqual({ status: 200, body: { ok: true, path: '/r/a b', git: { repo: true, branch: 'main', dirty: 0 } } });
    expect(seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /fb/runs/folders?git=later&project=p1', 'GET /fb/runs/folders/state?folder=%2Fr%2Fa%20b']);
    expect(checkLaunchGrant(KEY, seen[1]?.grant ?? '', { method: 'GET', path: '/runs/folders/state?folder=%2Fr%2Fa%20b' }, w.clock.t)).toEqual({ ok: true, person: 'assaf' });
    // the state is a read: a POST to it is not passed on
    expect(await w.call('/v1/launch/folders/state', { method: 'POST', session: s, body: {} })).toMatchObject({ status: 405 });
    expect(seen).toHaveLength(2);
  });

  it('serves the launch progress only as the live stream\'s launch topic (gateway/1.5, ADR-0050)', async () => {
    const { w, s } = await gw(await launcher([]));
    expect(await w.call('/v1/launch/stream', { session: s })).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });

  it('opens the launch topic\'s source with a grant, and names one that answers without a stream', async () => {
    const seen: Seen[] = [];
    const url = await launcher(seen);
    const link = new LauncherLink(url, (c) => `${c.person} ${c.method} ${c.path}`);
    const up = await link.open('assaf', new AbortController().signal);
    expect(up.ok && (await up.value.text())).toBe('data: {"type":"launch"}\n\n');
    expect(seen.map((x) => [x.url, x.grant])).toEqual([['/fb/runs/stream', 'assaf GET /runs/stream']]);
    const json = new LauncherLink(`${url}/elsewhere`, () => 'g');
    // no words in its answer: what came is named, never a cause guessed from the 403 (A10)
    expect(await json.open('assaf', new AbortController().signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('HTTP 403') as unknown } });
    // its own words: passed on as its refusal
    const said = new LauncherLink(`${url}/said`, () => 'g');
    expect(await said.open('assaf', new AbortController().signal)).toEqual({ ok: false, error: { code: 'refused', message: 'Runs can only be changed from the FlowBench app.', retryable: false } });
    const other = new LauncherLink(`${url}/other`, () => 'g');
    expect(await other.open('assaf', new AbortController().signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('no stream') as unknown } });
    const down = new LauncherLink('http://127.0.0.1:1/fb', () => 'g');
    expect(await down.open('assaf', new AbortController().signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('does not answer') as unknown } });
  });

  it('passes no other route, needs a session, and names a launcher that answers outside JSON', async () => {
    const seen: Seen[] = [];
    const { w, s } = await gw(await launcher(seen));
    expect(await w.call('/v1/launch/folders/add', { method: 'POST', session: s, body: {} })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    // ADR-0048 item 4: the dialog changes nothing in a repository, so the old fix route no longer passes.
    expect(await w.call('/v1/launch/folders/fix', { method: 'POST', session: s, body: {} })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await w.call('/v1/launch/launch', { session: s })).toMatchObject({ status: 405 });
    expect(await w.call('/v1/launch/folders')).toMatchObject({ status: 401 });
    expect(await w.call('/v1/launch/folders/clone/dismiss', { method: 'POST', session: s, body: {} })).toMatchObject({ status: 503, body: { code: 'unavailable', message: expect.stringContaining('no JSON') as unknown } });
    expect(seen.map((x) => x.url)).toEqual(['/fb/runs/folders/clone/dismiss']);
  });

  it('refuses an answer over its bound, a method it does not pass, and an answer that breaks', async () => {
    const { w, s } = await gw(await launcher([]));
    expect(await w.call('/v1/launch/folders/remove', { method: 'POST', session: s, body: { folder: '/r' } })).toMatchObject({ status: 503, body: { message: expect.stringContaining('more than') as unknown } });
    expect(await w.call('/v1/launch/folders', { method: 'DELETE', session: s })).toMatchObject({ status: 405 });
    expect(await w.call('/v1/launch/launch/plan', { method: 'POST', session: s, body: {} })).toMatchObject({ status: 503 });
  });

  it('without a launcher, says what to set; a launcher that does not answer is unavailable', async () => {
    const none = await gw(undefined);
    expect(await none.w.call('/v1/launch/folders', { session: none.s })).toMatchObject({ status: 404, body: { message: expect.stringContaining('FLOWBENCH_GATEWAY_LAUNCHER_URL') as unknown } });
    const down = await gw('http://127.0.0.1:1/fb');
    expect(await down.w.call('/v1/launch/folders', { session: down.s })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});
