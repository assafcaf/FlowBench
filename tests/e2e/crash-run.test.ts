/**
 * e2e: the whole app crashes (SIGKILL: no clean-up, as a power cut or an OOM kill) while two agent
 * turns of one run are at work side by side, and comes back on the same data (engine spec §5,
 * decision D6). The failure class is the one durable-execution engines are built against (Temporal
 * activities, LangGraph checkpoints): a side effect redone on its own after a restart, or a run left
 * hanging with work that nobody owns. What must hold: the run is still there; each turn that had
 * started is never redone on its own (its step halts, saying it may have done part of its work);
 * Retry runs each again from its brief; the run then goes on and ends as its workflow says; and the
 * neutral oracle finds nothing wrong with the log, crash included.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { checkRun, explain, mockScript, MOCK_AGENT } from '@flowbench/testkit';
import type { RunPlanContract } from '@flowbench/contracts';
import { app } from './app-process.js';
import { ROOT, commit, fb, git, sh, tmp } from './helpers.js';

const WF = join(ROOT, 'tests/ui/workflows/fidelity-release.json');
const HEADERS = { 'flowbench-client': 'web', 'content-type': 'application/json' };

interface Ev {
  seq: number;
  type: string;
  [k: string]: unknown;
}

const stops: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const s of stops.splice(0)) await s();
});

/** The run's events from the web door's stream, from `after` until one satisfies `done` (that one included). */
async function until(web: string, runId: string, after: number, done: (e: Ev) => boolean): Promise<Ev[]> {
  const s = await open(web, runId, after);
  const reader = s.body?.getReader();
  if (reader === undefined) throw new Error('the door gave no stream');
  const evs: Ev[] = [];
  let text = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`the stream of ${runId} ended before the event waited for; it had: ${evs.map((e) => e.type).join(', ')}`);
    text += new TextDecoder().decode(chunk.value);
    const parts = text.split('\n\n');
    text = parts.pop() ?? '';
    for (const p of parts) {
      const data = p.split('\n').find((l) => l.startsWith('data: '));
      if (data === undefined) continue;
      const e = JSON.parse(data.slice(6)) as Ev;
      evs.push(e);
      if (done(e)) {
        await reader.cancel();
        return evs;
      }
    }
  }
}

/**
 * The stream, as a client opens it: an answer the Gateway marks retryable (the engine that came
 * back does not hold the run until the crashed one's lease runs out, assumption P2) is asked again,
 * a little later each time, a bounded number of times; anything else fails at once.
 */
async function open(web: string, runId: string, after: number): Promise<Response> {
  for (let i = 0; ; i++) {
    const s = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/stream?after=${String(after)}`, { headers: HEADERS });
    if (s.ok) return s;
    const text = await s.text();
    const retryable = (JSON.parse(text) as { retryable?: boolean }).retryable === true;
    if (!retryable || i >= 40) throw new Error(`the stream of ${runId} was refused: HTTP ${String(s.status)} ${text}`);
    await sleep(Math.min(100 * 2 ** i, 1000));
  }
}

let keys = 0;
async function command(web: string, runId: string, type: string, body: Record<string, unknown>): Promise<void> {
  const r = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/commands`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': `k-${type}-${String(++keys)}` }, body: JSON.stringify({ type, body }) });
  expect(r.status, await r.clone().text()).toBe(200);
}

describe('the app crashes while two turns are at work', { timeout: 240_000 }, () => {
  it('nothing started is redone on its own: both steps halt, Retry runs each from its brief, and the run ends as its workflow says', async () => {
    const repo = tmp('crash-repo');
    sh(repo, 'git', ['init', '-q', '-b', 'main']);
    git(repo, 'config', 'user.name', 'e2e');
    git(repo, 'config', 'user.email', 'e2e@example.invalid');
    commit(repo, 'start');
    const dressed = fb('dress', WF, repo, '--apply');
    expect(dressed.code, dressed.out + dressed.err).toBe(0);
    const base = commit(repo, 'dress with release-review');

    // the first session of the coder and of the scribe never answers (the crash comes mid-turn); every later one works
    const m = mockScript({
      rules: [
        { match: 'RELEASE-PLAN', turns: [{ write: 'outputs', text: '- bump the version\n' }] },
        // context is reported mid-turn, before the hang: the sign that the agent has the prompt
        { match: 'RELEASE-CODE', times: 1, turns: [{ context: { used: 1000, size: 200000 }, hang: true }] },
        { match: 'RELEASE-CODE', turns: [{ write: 'outputs', text: 'changed\nOK\n' }] },
        { match: 'RELEASE-DOCS', times: 1, turns: [{ context: { used: 1000, size: 200000 }, hang: true }] },
        { match: 'RELEASE-DOCS', turns: [{ write: 'outputs', text: 'Version bumped.\n' }] },
        { match: 'RELEASE-NEWS', turns: [{ write: 'outputs', text: 'We released.\n' }] },
      ],
      default: [{ say: 'No rule for this step.', write: false }],
    });
    const data = tmp('crash-data');
    const env = {
      ...(process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {}),
      FLOWBENCH_ENGINE_DATA_DIR: join(data, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(data, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(data, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(data, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: repo }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK_AGENT], env: { FB_MOCK_SCRIPT: m.path } }),
      FLOWBENCH_WEB_PORT: '0',
      FLOWBENCH_CLAUDE: 'off',
      // the shortest lease the engine takes, so the engine that comes back takes the run over soon
      FLOWBENCH_ENGINE_LEASE_MS: '3000',
    };

    const first = await app(env);
    stops.push(first.stop);
    const made = await fetch(`${first.web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': 'k-create' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'release', name: 'Release', doc: JSON.parse(readFileSync(WF, 'utf8')) as unknown, note: '' } }) });
    expect(made.status, await made.clone().text()).toBe(200);
    const started = await fetch(`${first.web}/__flowbench/gateway/v1/runs`, { method: 'POST', headers: { ...HEADERS, 'idempotency-key': 'k-start' }, body: JSON.stringify({ project: 'release', version: 1, place: { repo: 'shop', base, branch: 'flowbench/run-crash' }, bindings: [], inputs: { request: 'Release 4.0' }, params: {} }) });
    expect(started.status, await started.clone().text()).toBe(200);
    const { runId } = (await started.json()) as { runId: string };

    // wait until both agents are mid-turn: each has its prompt and has reported its context
    const turns = new Map<string, string>();
    const atWork = new Set<string>();
    const before = await until(first.web, runId, 0, (e) => {
      const t = e.type === 'EffectRequested' && (e['input'] as { kind: string }).kind === 'turn' ? String(e['inst']) : undefined;
      if (t !== undefined) turns.set(String(e['id']), t);
      if (e.type === 'EffectProgress' && (e['progress'] as { kind: string }).kind === 'usage') {
        const inst = turns.get(String(e['id']));
        if (inst !== undefined) atWork.add(inst);
      }
      return atWork.has('main:code') && atWork.has('main:docs');
    });
    await first.crash();
    stops.splice(stops.indexOf(first.stop), 1);
    expect(before.some((e) => e.type === 'RunEnded')).toBe(false);

    // the app comes back on the same data; both started turns halt, neither is redone on its own
    const second = await app(env);
    stops.push(second.stop);
    // each halt's id is its own (ADR-0051): `halt<seq>` of its Halted event
    const halted = new Map<string, string>();
    const after = await until(second.web, runId, before.at(-1)?.seq ?? 0, (e) => {
      if (e.type === 'Halted') halted.set(String(e['inst']), `halt${String(e.seq)}`);
      return halted.has('main:code') && halted.has('main:docs');
    });
    expect(after.filter((e) => e.type === 'Resumed').map((e) => e['crash'])).toEqual([true]);
    for (const h of after.filter((e) => e.type === 'Halted')) {
      expect(String(h['why'])).toMatch(/part of its work/i);
      expect(h['kind']).toBe('crash');
    }
    const turnsAfterCrash = after.filter((e) => e.type === 'EffectRequested' && (e['input'] as { kind: string }).kind === 'turn');
    expect(turnsAfterCrash).toEqual([]);

    // Retry each: each runs again from its brief, and the run goes on to its gate; Ship ends it
    await command(second.web, runId, 'resumeHalt', { halt: halted.get('main:code'), action: 'retry' });
    await command(second.web, runId, 'resumeHalt', { halt: halted.get('main:docs'), action: 'retry' });
    const toGate = await until(second.web, runId, after.at(-1)?.seq ?? 0, (e) => e.type === 'AskedPerson' && e['inst'] === 'main:review');
    const ask = toGate.at(-1);
    await command(second.web, runId, 'answer', { item: String(ask?.['item']), answer: 'ship' });
    const rest = await until(second.web, runId, ask?.seq ?? 0, (e) => e.type === 'RunEnded');
    expect(rest.at(-1)?.['result']).toBe('success');

    // the whole log, crash included, keeps every guarantee
    const all = await until(second.web, runId, 0, (e) => e.type === 'RunEnded');
    const plan = all.find((e) => e.type === 'RunStarted')?.['plan'] as RunPlanContract;
    const report = checkRun({ events: all, plan, definition: JSON.parse(readFileSync(WF, 'utf8')) as unknown });
    expect(explain(report.violations, 20)).toBe(explain([], 20));
    // what each agent was sent: the coder and the scribe each had two sessions, the second from the brief
    const prompts = readFileSync(m.record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; n?: number; prompt?: string }).filter((r) => r.kind === 'prompt');
    for (const tag of ['RELEASE-CODE', 'RELEASE-DOCS']) {
      const firsts = prompts.filter((r) => r.n === 1 && r.prompt?.includes(tag) === true);
      expect(firsts, tag).toHaveLength(2);
      expect(firsts[0]?.prompt, tag).toBe(firsts[1]?.prompt);
    }
  });
});
