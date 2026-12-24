import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GATEWAY_CONTRACT, ok, type Result } from '@flowbench/contracts';
import { ANSWER_MAX_BYTES, CLIENT_NAME, gatewayDrafts, grantFromFile, type Drafts } from '../src/index.js';
import { DOC, grantFile, tmp } from './support.js';

const GRANT = 'fbg_secret-grant-value';

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

type Answer = { status: number; body: string; headers?: Record<string, string> } | 'hang-up';

/** A Gateway on a free local port that records each request and answers what the test says. */
async function gateway(answer: (seen: Seen) => Answer): Promise<{ url: string; seen: Seen[]; server: Server }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(s);
      const a = answer(s);
      if (a === 'hang-up') {
        res.socket?.destroy();
        return;
      }
      res.writeHead(a.status, { 'content-type': 'application/json', ...a.headers });
      res.end(a.body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  return { url: `http://127.0.0.1:${String(addr.port)}`, seen, server };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => { resolve(); }))));
});

const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
const grant = (): Promise<Result<string>> => Promise.resolve(ok(GRANT));
const drafts = (url: string): Drafts => gatewayDrafts({ url, grant, timeoutMs: 10_000 });
const never = (r: Result<unknown>): void => {
  expect(JSON.stringify(r)).not.toContain(GRANT);
};

describe('the Gateway adapter of the drafts port', () => {
  it('reads the draft as the person, with the contract, client and grant headers (WT10)', async () => {
    const g = await gateway(() => json(200, { project: 'demo', revision: 4, basedOn: 1, hash: 'sha256:x', savedAt: 'now', doc: DOC }));
    const r = await drafts(g.url).read('demo');
    expect(r).toEqual({ ok: true, value: { doc: DOC, revision: 4 } });
    const [s] = g.seen;
    expect(s?.method).toBe('POST');
    expect(s?.url).toBe('/v1/registry');
    expect(JSON.parse(s?.body ?? '')).toEqual({ type: 'draft.get', v: 1, body: { project: 'demo' } });
    expect(s?.headers['idempotency-key']).toBeUndefined();
    expect(s?.headers['authorization']).toBe(`Bearer ${GRANT}`);
    expect(s?.headers['flowbench-contract']).toBe(GATEWAY_CONTRACT);
    expect(s?.headers['flowbench-client']).toBe(CLIENT_NAME);
  });

  it('saves with the revision read and the idempotency key, and answers the new revision (WT10)', async () => {
    const g = await gateway(() => json(200, { project: 'demo', revision: 5, name: 'Demo' }));
    const r = await drafts(g.url).save('demo', DOC, 4, 'key-1');
    expect(r).toEqual({ ok: true, value: { revision: 5 } });
    const [s] = g.seen;
    expect(s?.method).toBe('POST');
    expect(s?.url).toBe('/v1/registry');
    expect(s?.headers['idempotency-key']).toBe('key-1');
    expect(s?.headers['content-type']).toBe('application/json');
    expect(s?.headers['authorization']).toBe(`Bearer ${GRANT}`);
    expect(JSON.parse(s?.body ?? '')).toEqual({ type: 'draft.save', v: 1, body: { project: 'demo', expectedRevision: 4, doc: DOC } });
  });

  it('maps 409 to conflict, and passes every other refusal on with its code (WT11)', async () => {
    let status = 409;
    const g = await gateway(() => json(status, { code: status === 409 ? 'conflict' : 'not_found', message: 'Read it again.', retryable: false, ...(status === 404 ? { details: { project: 'demo' } } : {}) }));
    const c = await drafts(g.url).save('demo', DOC, 1, 'k');
    expect(c.ok ? undefined : c.error.code).toBe('conflict');
    status = 404;
    const n = await drafts(g.url).read('demo');
    expect(n).toEqual({ ok: false, error: { code: 'not_found', message: 'Read it again.', retryable: false, details: { project: 'demo' } } });
  });

  it('a refused grant is refused, telling what to do, and never shows the grant (WT11)', async () => {
    const g = await gateway(() => json(401, { code: 'refused', message: `Bad token ${GRANT.slice(0, 3)}`, retryable: false, reason: 'session' }));
    const r = await drafts(g.url).read('demo');
    expect(r.ok ? undefined : r.error.code).toBe('refused');
    expect(r.ok ? '' : r.error.message).toContain('grant');
    never(r);
  });

  it('proves every answer: a wrong shape, a non-JSON body or a bad refusal is the Gateway\'s fault, named (WT12)', async () => {
    let answer: Answer = json(200, { revision: 0, doc: DOC });
    const g = await gateway(() => answer);
    const d = drafts(g.url);
    for (const [a, call] of [
      [json(200, { revision: 0, doc: DOC }), () => d.read('demo')],
      [json(200, { revision: 2, doc: [] }), () => d.read('demo')],
      [json(200, { revision: 'two' }), () => d.save('demo', DOC, 1, 'k')],
      [{ status: 200, body: 'not json' }, () => d.read('demo')],
      [json(500, { oops: true }), () => d.read('demo')],
    ] as const) {
      answer = a;
      const r = await call();
      expect(r.ok).toBe(false);
      expect(r.ok ? '' : r.error.code).toBe('unavailable');
      expect(r.ok ? '' : r.error.message).toContain(`The Gateway at ${g.url} answered`);
      never(r);
    }
  });

  it('refuses an answer longer than its bound, declared or streamed, never cutting it (WT12)', async () => {
    const big = 'x'.repeat(ANSWER_MAX_BYTES + 1);
    let chunked = false;
    const g = await gateway(() => (chunked ? { status: 200, body: big, headers: { 'transfer-encoding': 'chunked' } } : { status: 200, body: big, headers: { 'content-length': String(big.length) } }));
    const declared = await drafts(g.url).read('demo');
    expect(declared.ok ? '' : declared.error.message).toContain(`longer than ${String(ANSWER_MAX_BYTES)} bytes`);
    chunked = true;
    const streamed = await drafts(g.url).read('demo');
    expect(streamed.ok ? '' : streamed.error.message).toContain(`longer than ${String(ANSWER_MAX_BYTES)} bytes`);
  });

  it('a Gateway that does not answer, or hangs up, is unavailable, naming its URL and never the grant (WT13)', async () => {
    const g = await gateway(() => 'hang-up');
    const hung = await drafts(g.url).read('demo');
    expect(hung.ok ? '' : hung.error.code).toBe('unavailable');
    never(hung);
    const closed = await drafts('http://127.0.0.1:1').save('demo', DOC, 1, 'k');
    expect(closed.ok ? '' : closed.error.message).toContain('The Gateway at http://127.0.0.1:1 does not answer');
    never(closed);
  });

  it('reads the grant from its file on each call, and a grant that cannot be read sends nothing (WT13)', async () => {
    const g = await gateway(() => json(200, { revision: 1, doc: DOC }));
    const path = grantFile(GRANT);
    const d = gatewayDrafts({ url: g.url, grant: grantFromFile(path, process.platform !== 'win32'), timeoutMs: 10_000 });
    expect((await d.read('demo')).ok).toBe(true);
    expect(g.seen[0]?.headers['authorization']).toBe(`Bearer ${GRANT}`);
    const missing = gatewayDrafts({ url: g.url, grant: grantFromFile(join(tmp(), 'none'), true), timeoutMs: 10_000 });
    const r = await missing.read('demo');
    expect(r.ok ? '' : r.error.code).toBe('unavailable');
    expect(r.ok ? '' : r.error.message).toContain('The grant file cannot be used: The secret file');
    expect(g.seen).toHaveLength(1);
  });

  it('names the project in the call, as it is (WT10)', async () => {
    const g = await gateway(() => json(200, { revision: 1, doc: DOC }));
    await drafts(g.url).read('a b/c');
    expect(JSON.parse(g.seen[0]?.body ?? '')).toEqual({ type: 'draft.get', v: 1, body: { project: 'a b/c' } });
  });

  it('reads the parts a person protected with the draft, leaving out a kind it does not know (WT17)', async () => {
    const judge = { kind: 'entity', collection: 'agents', name: 'judge' };
    const g = await gateway(() => json(200, { revision: 2, doc: DOC, protected: [judge, { kind: 'later', what: 'x' }] }));
    expect(await drafts(g.url).read('demo')).toEqual({ ok: true, value: { doc: DOC, revision: 2, protected: [judge] } });
  });

  it('reads and saves a named proposal instead of the draft when it is given one (WT18)', async () => {
    const g = await gateway((req) => json(200, (JSON.parse(req.body) as { type: string }).type === 'proposal.get' ? { proposal: 'idea', revision: 3, doc: DOC } : { proposal: 'idea', revision: 4 }));
    const d = gatewayDrafts({ url: g.url, grant, timeoutMs: 10_000, proposal: 'idea' });
    expect(await d.read('demo')).toEqual({ ok: true, value: { doc: DOC, revision: 3 } });
    expect(await d.save('demo', DOC, 3, 'key-2')).toEqual({ ok: true, value: { revision: 4 } });
    expect(g.seen.map((s) => JSON.parse(s.body) as unknown)).toEqual([
      { type: 'proposal.get', v: 1, body: { project: 'demo', proposal: 'idea' } },
      { type: 'proposal.save', v: 1, body: { project: 'demo', expectedRevision: 3, doc: DOC, proposal: 'idea' } },
    ]);
  });
});
