/**
 * Live check against real agents (spends usage): FLOWBENCH_LIVE=claude[,codex,gemini] npx vitest run test/live.
 * Starts the middleware on a real port, runs one turn that must edit the workflow through the
 * flowbench tools, and prints what happened. Skipped unless FLOWBENCH_LIVE is set.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import example from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };
import { claudeMiddleware, configStore, probeAgent, agentOf, type StudioEvent } from '../src/index.js';

const LIVE = (process.env.FLOWBENCH_LIVE ?? '').split(',').filter(Boolean);
const TMP = mkdtempSync(join(tmpdir(), 'fb-live-'));
let server: Server;
let port = 0;
const config = configStore(TMP);

beforeAll(async () => {
  if (!LIVE.length) return;
  const mw = claudeMiddleware({ readDirs: [], config });
  server = createServer((req, res) => void mw(req, res, () => res.end()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  rmSync(TMP, { recursive: true, force: true });
});

describe.runIf(LIVE.length > 0)('live agents', () => {
  for (const id of LIVE) {
    it(`${id}: probe, then a turn that edits the workflow`, async () => {
      const agent = agentOf(id)!;
      const p = await probeAgent(agent, TMP);
      console.log(`[${id}] probe`, JSON.stringify(p).slice(0, 800));
      expect(p.ok).toBe(true);
      config.save({ agent: id, models: {} });
      const doc = example as unknown as WorkflowFile;
      const r = await fetch(`http://127.0.0.1:${port}/__flowbench/claude/turn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Set the harness description to "Live ACP check". One short sentence back, nothing else.', doc }),
      });
      const events = (await r.text()).trim().split('\n').map((l) => JSON.parse(l) as StudioEvent);
      const text = events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
      console.log(`[${id}] events`, events.filter((e) => e.type !== 'text' && e.type !== 'doc').map((e) => JSON.stringify(e).slice(0, 300)).join('\n'));
      console.log(`[${id}] text`, text.trim());
      const docs = events.filter((e): e is Extract<StudioEvent, { type: 'doc' }> => e.type === 'doc');
      expect(events.at(-1)).toMatchObject({ type: 'done', ok: true });
      expect(docs.at(-1)?.doc.harness.description).toBe('Live ACP check');
    }, 300_000);
  }
});
