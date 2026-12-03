import { readFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digestOf, entriesOf } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { findRoute, type Ask } from '../src/index.js';

const pad = JSON.parse(readFileSync(new URL('../../../fixtures/pad-like/workflow.json', import.meta.url), 'utf8')) as WorkflowFile;
const BASE = '/__flowbench/claude';

describe('the find route', () => {
  let server: Server;
  let port = 0;
  let asked = '';
  let answer = '';
  const ask: Ask = async (prompt) => {
    asked = prompt;
    return { text: answer, costUsd: 0.01 };
  };
  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = () => new Promise<string>((r) => { let t = ''; req.on('data', (c) => (t += c)); req.on('end', () => r(t)); });
      void findRoute(BASE, req.url!, req, res, body, { ask, agentName: () => 'Claude Code' }).then((h) => h || res.end('next'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const rq = request({ host: '127.0.0.1', port, method, path: BASE + path, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve({ status: res.statusCode!, json: JSON.parse(t) as Record<string, unknown> }));
      });
      rq.on('error', reject);
      rq.end(body === undefined ? undefined : JSON.stringify(body));
    });

  it('reranks the candidates only, and drops invented picks', async () => {
    const cands = entriesOf(pad, { prefix: 'p1/' }).map(digestOf);
    answer = 'Here: {"picks":[{"key":"p1/ship","why":"Has an approval gate."},{"key":"nope","why":"x"}]}';
    const r = await call('POST', '/find', { query: 'ship with approvals', candidates: cands });
    expect(r.json).toEqual({ ok: true, picks: [{ key: 'p1/ship', why: 'Has an approval gate.' }], agent: 'Claude Code', costUsd: 0.01 });
    expect(asked).toContain('Use case: ship with approvals');
    expect(asked).toContain('[p1/build]');
    answer = 'I cannot';
    expect((await call('POST', '/find', { query: 'x', candidates: cands })).status).toBe(502);
    expect((await call('POST', '/find', { query: '', candidates: cands })).status).toBe(400);
    expect((await call('POST', '/find', { query: 'x', candidates: [] })).status).toBe(400);
  });
});
