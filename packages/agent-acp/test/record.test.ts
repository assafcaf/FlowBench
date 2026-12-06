/**
 * Records one real agent turn as a transcript (ADR-0051 item 3). Skipped unless asked:
 *
 *   FLOWBENCH_RECORD=claude npx vitest run test/record.test.ts
 *
 * The agent is the one the engine starts for that harness: `FLOWBENCH_ENGINE_AGENT` and
 * `FLOWBENCH_ENGINE_AGENTS`, read as the engine reads them (in the engine's container they are
 * set), so a recording matches a run. `FLOWBENCH_RECORD_AGENT` names another command instead.
 * The transcript goes to `FLOWBENCH_RECORD_OUT` (a folder that outlives a container, e.g. a mounted
 * one), else to `test/transcripts/`. The turn
 * runs in a new git folder of its own, with a fixed prompt that reads, writes and runs a command, and
 * allows every tool call it asks for. Only the agent's own messages are kept: read the file before
 * committing it (it holds the folder's path and whatever the agent said).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnyMessage, ClientApp, Stream } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { AgentCommand, AgentCommands, ServerDefs, acpRunner, agentsByHarness, envSetup, spawnAgent, type Connect } from '../src/index.js';
import { ctx } from './fake.js';
import { TRANSCRIPTS, type Transcript } from './transcripts.js';

const harness = process.env['FLOWBENCH_RECORD'];
const own = process.env['FLOWBENCH_RECORD_AGENT'];
const command = own ?? process.env['FLOWBENCH_ENGINE_AGENT'];
const out = process.env['FLOWBENCH_RECORD_OUT'] ?? TRANSCRIPTS;
const PROMPT = 'Read README.md, then write notes.md holding one line that sums it up, then run `ls` and say you are done.';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

describe.skipIf(harness === undefined || command === undefined)('record a real agent turn', () => {
  it('runs one turn and keeps what the agent sent', { timeout: 600_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-record-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, 'README.md'), '# Owls\n\nA small app that lists owls seen in the garden, by night.\n');
    mkdirSync(join(dir, '.flowbench', 'agents'), { recursive: true });
    writeFileSync(join(dir, '.flowbench', 'agents', 'recorder.md'), 'You do what you are asked, briefly.\n');
    const heard: AnyMessage[] = [];
    // the agent's side of the wire, as it came: every message it sent the engine
    const tap: Connect = (app, l) =>
      spawnAgent(
        Object.assign(Object.create(app) as ClientApp, {
          connect: (s: Stream) => app.connect({ writable: s.writable, readable: s.readable.pipeThrough(new TransformStream<AnyMessage, AnyMessage>({
                transform: (m, c) => {
                  heard.push(m);
                  c.enqueue(m);
                },
              })) }),
        }),
        l,
      );
    const c = ctx({ answer: (a) => a.options.find((o) => /allow/i.test(o.id))?.id ?? a.options[0]?.id });
    // the engine's own agents by harness, or the one named for the recording, as that harness's
    const main = AgentCommand.parse(JSON.parse(command ?? '{}'));
    const more = own === undefined ? AgentCommands.parse(JSON.parse(process.env['FLOWBENCH_ENGINE_AGENTS'] ?? '{}')) : {};
    const agent = own === undefined ? agentsByHarness(main, more).get(harness ?? '') : { ...main, target: harness ?? '' };
    if (agent === undefined) throw new Error(`The engine runs no agent for "${String(harness)}": set it in FLOWBENCH_ENGINE_AGENTS, or name one in FLOWBENCH_RECORD_AGENT.`);
    const end = await acpRunner({ setup: envSetup(agent, {}, process.env), servers: ServerDefs.parse({}), secretsOf: () => new Map(), env: process.env, connect: tap, installed: () => Promise.resolve(true) }).run({
      runId: 'rec',
      inst: 'main:record',
      agent: 'recorder',
      step: 'record',
      cwd: dir,
      text: PROMPT,
      brief: PROMPT,
      readDirs: [dir],
      env: {},
      ctx: c,
    });
    expect(end.stopReason).toBe('end_turn');
    const params = (m: AnyMessage): Obj => (isObj(m) && isObj((m as Obj)['params']) ? ((m as Obj)['params'] as Obj) : {});
    const result = (m: AnyMessage): Obj => (isObj(m) && isObj((m as Obj)['result']) ? ((m as Obj)['result'] as Obj) : {});
    const init = heard.map(result).find((r) => isObj(r['agentInfo']));
    const info = isObj(init?.['agentInfo']) ? init['agentInfo'] : {};
    const opened = heard.map(result).find((r) => typeof r['sessionId'] === 'string' || Array.isArray(r['configOptions']));
    const option = Array.isArray(opened?.['configOptions']) ? opened['configOptions'] : undefined;
    const t: Transcript = {
      harness: harness ?? '',
      agent: `${typeof info['name'] === 'string' ? info['name'] : String(command)} ${typeof info['version'] === 'string' ? info['version'] : ''}`.trim(),
      recordedAt: new Date().toISOString(),
      ...(option !== undefined ? { option } : {}),
      ...(agent.modelAt !== undefined ? { modelAt: agent.modelAt } : {}),
      updates: heard.filter((m) => isObj(m) && (m as Obj)['method'] === 'session/update').map((m) => params(m)['update']),
      answer: heard.map(result).find((r) => typeof r['stopReason'] === 'string'),
    };
    mkdirSync(out, { recursive: true });
    const file = join(out, `${harness ?? 'agent'}-${t.recordedAt.slice(0, 10)}.json`);
    writeFileSync(file, `${JSON.stringify(t, null, 2)}\n`);
    console.log(`Recorded ${String(t.updates.length)} updates to ${file}`);
  });
});
