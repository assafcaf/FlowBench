/**
 * e2e (ADR-0063): a step whose block keeps its session goes on in it when a loop sends the work
 * back. The whole app runs a workflow whose reviewer (a gate) rejects the plan once, with a comment;
 * the plan's agent (the testkit's mock ACP agent, a real process) is asked to continue the session
 * its first try worked in, in a new process, and told only the reviewer's words. The neutral oracle
 * finds nothing wrong with the log.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkRun, explain, mockScript, MOCK_AGENT } from '@flowbench/testkit';
import type { RunPlanContract } from '@flowbench/contracts';
import { app } from './app-process.js';
import { ROOT, commit, fb, git, sh, tmp } from './helpers.js';

const WF = join(ROOT, 'tests/e2e/workflows/kept-session.json');
const HEADERS = { 'flowbench-client': 'web', 'content-type': 'application/json' };
const COMMENT = 'Shorter, please: one step per line.';

interface Ev {
  seq: number;
  type: string;
  [k: string]: unknown;
}

const stops: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const s of stops.splice(0)) await s();
});

/** The run's events as the web door streams them, answering the gate: reject with a comment the first time, approve after. */
async function follow(web: string, runId: string): Promise<Ev[]> {
  const evs: Ev[] = [];
  let asked = 0;
  const s = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/stream?after=0`, { headers: HEADERS });
  const reader = s.body?.getReader();
  if (reader === undefined) throw new Error('the door gave no stream');
  let text = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`the stream of ${runId} ended before the run did; it had: ${evs.map((e) => e.type).join(', ')}`);
    text += new TextDecoder().decode(chunk.value);
    const parts = text.split('\n\n');
    text = parts.pop() ?? '';
    for (const p of parts) {
      const data = p.split('\n').find((l) => l.startsWith('data: '));
      if (data === undefined) continue;
      const e = JSON.parse(data.slice(6)) as Ev;
      evs.push(e);
      if (e.type === 'AskedPerson') {
        const body = (asked += 1) === 1 ? { item: e['item'], answer: 'reject', comment: COMMENT } : { item: e['item'], answer: 'approve' };
        const r = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/commands`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': `k-answer-${String(asked)}` }, body: JSON.stringify({ type: 'answer', body }) });
        expect(r.status, await r.clone().text()).toBe(200);
      }
      if (e.type === 'RunEnded') {
        await reader.cancel();
        return evs;
      }
    }
  }
}

describe('a loop goes back to a step that keeps its session', { timeout: 180_000 }, () => {
  it('its second try continues the first try\'s session, told the reviewer\'s words, and the run ends in success', async () => {
    const repo = tmp('kept-session-repo');
    sh(repo, 'git', ['init', '-q', '-b', 'main']);
    git(repo, 'config', 'user.name', 'e2e');
    git(repo, 'config', 'user.email', 'e2e@example.invalid');
    commit(repo, 'start');
    const dressed = fb('dress', WF, repo, '--apply');
    expect(dressed.code, dressed.out + dressed.err).toBe(0);
    const base = commit(repo, 'dress with kept-session');

    const m = mockScript({ rules: [{ match: 'Write the plan', turns: [{ write: 'outputs', text: '- step one\n' }] }], default: [{ say: 'No rule for this step.', write: false }] });
    const data = tmp('kept-session-data');
    const running = await app({
      ...(process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {}),
      FLOWBENCH_ENGINE_DATA_DIR: join(data, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(data, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(data, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(data, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: repo }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK_AGENT], env: { FB_MOCK_SCRIPT: m.path } }),
      FLOWBENCH_WEB_PORT: '0',
      FLOWBENCH_CLAUDE: 'off',
    });
    stops.push(running.stop);
    const web = running.web;

    const made = await fetch(`${web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': 'k-create' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'kept', name: 'Kept session', doc: JSON.parse(readFileSync(WF, 'utf8')) as unknown, note: '' } }) });
    expect(made.status, await made.clone().text()).toBe(200);
    const started = await fetch(`${web}/__flowbench/gateway/v1/runs`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': 'k-start' }, body: JSON.stringify({ project: 'kept', version: 1, place: { repo: 'shop', base, branch: 'flowbench/run-kept' }, bindings: [], inputs: { ticket: 'Add a feature flag.' }, params: {} }) });
    expect(started.status, await started.clone().text()).toBe(200);
    const { runId } = (await started.json()) as { runId: string };

    const evs = await follow(web, runId);
    expect(evs.filter((e) => e.type === 'Halted').map((e) => String(e['why']))).toEqual([]);
    expect(evs.find((e) => e.type === 'RunEnded')?.['result']).toBe('success');

    // the engine asked the second try to go on in the first try's session, as one it must continue
    const turns = evs.filter((e) => e.type === 'EffectRequested' && (e['input'] as { kind: string }).kind === 'turn').map((e) => e['input'] as { fresh: boolean; session?: string; say?: string; keep?: boolean });
    const first = evs.find((e) => e.type === 'EffectDone' && (e['result'] as { kind: string }).kind === 'turn')?.['result'] as { session?: string } | undefined;
    expect(first?.session).toBeDefined();
    expect(turns).toHaveLength(2);
    expect(turns[0]?.fresh).toBe(true);
    expect(turns[1]).toMatchObject({ fresh: false, session: first?.session, keep: true });
    expect(turns[1]?.say).toContain(COMMENT);

    // the agent made one session; its second prompt, in a new process, went to that same session and said only the reviewer's words
    const rec = readFileSync(m.record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; sessionId?: string; n?: number; prompt?: string });
    expect(rec.filter((r) => r.kind === 'session')).toHaveLength(1);
    const prompts = rec.filter((r) => r.kind === 'prompt');
    expect(prompts.map((r) => [r.sessionId, r.n])).toEqual([
      [first?.session, 1],
      [first?.session, 2],
    ]);
    expect(prompts[1]?.prompt).toBe(turns[1]?.say);

    // the whole log keeps every guarantee
    const plan = evs.find((e) => e.type === 'RunStarted')?.['plan'] as RunPlanContract;
    const report = checkRun({ events: evs, plan, definition: JSON.parse(readFileSync(WF, 'utf8')) as unknown });
    expect(explain(report.violations, 20)).toBe(explain([], 20));
  });
});
