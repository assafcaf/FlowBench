/**
 * The agent worker over ACP (services doc: "one ACP session per instance; steer, cancel,
 * permission requests; usage live"; reports AgentStarted, AgentAsked, AgentUsage, AgentEnded
 * {stop reason, tokens}). It does the `turn` effect of contracts/engine.ts and reports Progress.
 *
 * Driven by the mock ACP agent (testkit), a real process speaking ACP over stdio, so this costs
 * nothing and needs no network. Every expectation names its source:
 *   - the turn effect and result types, and the Progress kinds (contracts/engine.ts);
 *   - "a new session from `prompt`, or the session `session` told `say`" (EffectInput.turn);
 *   - no words of our own in an agent's prompt (assaf, 2026-12-01; docs/engine.md "No words of
 *     our own"): the agent receives exactly the prompt the engine gave, byte for byte;
 *   - Stop ends the work (WorkerCtx.signal) through ACP session/cancel;
 *   - a permission request is a question to the person inside the turn (Progress `permission`,
 *     WorkerCtx.permission), and the chosen option goes back to the agent.
 * Open with the engine thread, so not tested yet: how steering words reach a working agent over
 * ACP, and how `agent` picks a launch when a run has several.
 */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mockLaunch, mockScript, transcript, type MockScript } from '@flowbench/testkit';
import { agentWorker, missing } from '../sut.js';
import { makeRepo, type Repo } from '../support/repo.js';
import { recorder } from './ctx.js';

const repos: Repo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.dispose();
});

const PROMPT = 'You are the writer.\n\nWrite the note to `notes/a.md`.\n\nUnicode stays: “quotes”, é, 日本, emoji 🙂, and {braces}.\n';

async function setup(s: MockScript) {
  const r = makeRepo();
  repos.push(r);
  const m = mockScript(s);
  const w = await agentWorker!({ root: r.root, agent: mockLaunch(m.path) });
  return { r, m, w };
}
const turn = (r: Repo, extra: Record<string, unknown> = {}) => ({ kind: 'turn' as const, inst: 'main:write', agent: 'writer', step: 'write', fresh: true, prompt: PROMPT, outputs: ['notes/a.md'], cwd: r.root, ...extra });
const prompts = async (record: string) => (await transcript(record)).filter((x) => x.kind === 'prompt');

describe.skipIf(!agentWorker)(`agent worker${agentWorker ? '' : ` (${missing('@flowbench/engine/workers agentWorker')})`}`, () => {
  it('a turn opens a session where the instance works, and the agent gets the prompt exactly, with nothing added', async () => {
    const { r, m, w } = await setup({ default: [{ say: 'Wrote it.', write: [{ path: 'notes/a.md', text: 'hello' }] }] });
    const res = (await w.perform(turn(r), recorder().ctx)) as Record<string, unknown>;
    const [p] = await prompts(m.record);
    expect(p!.prompt).toBe(PROMPT);
    expect(p!.cwd).toBe(r.root);
    expect(res).toMatchObject({ kind: 'turn', stopReason: 'end_turn', last: 'Wrote it.' });
    expect(typeof res.session).toBe('string');
  });

  it('answers a hash for each output it wrote and null for each it did not', async () => {
    const { r, w } = await setup({ default: [{ write: [{ path: 'notes/a.md', text: 'hello' }] }] });
    const res = (await w.perform(turn(r, { outputs: ['notes/a.md', 'notes/b.md'] }), recorder().ctx)) as unknown as { hashes: Record<string, string | null> };
    expect(Object.keys(res.hashes).sort()).toEqual(['notes/a.md', 'notes/b.md']);
    expect(typeof res.hashes['notes/a.md']).toBe('string');
    expect(res.hashes['notes/b.md']).toBeNull();
  });

  it('carries the agent’s own token count, never an estimate', async () => {
    const { r, w } = await setup({ default: [{ write: [{ path: 'notes/a.md', text: 'x' }], usage: { inputTokens: 1234, outputTokens: 56 } }] });
    const res = (await w.perform(turn(r), recorder().ctx)) as unknown as { tokens?: { input: number; output: number } };
    expect(res.tokens).toEqual({ input: 1234, output: 56 });
  });

  it('a turn the agent reports nothing for has no tokens, rather than zero', async () => {
    const { r, w } = await setup({ default: [{ write: [{ path: 'notes/a.md', text: 'x' }] }] });
    const res = (await w.perform(turn(r), recorder().ctx)) as unknown as { tokens?: unknown };
    expect(res.tokens).toBeUndefined();
  });

  for (const stop of ['max_tokens', 'max_turn_requests', 'refusal'] as const)
    it(`passes the agent’s stop reason through as it is: ${stop}`, async () => {
      const { r, w } = await setup({ default: [{ stop, write: false }] });
      expect(await w.perform(turn(r), recorder().ctx)).toMatchObject({ kind: 'turn', stopReason: stop });
    });

  it('an agent that asks ends its turn with the question as `last` and its outputs missing', async () => {
    const { r, w } = await setup({ default: [{ ask: 'Which file did you mean?' }] });
    const res = (await w.perform(turn(r), recorder().ctx)) as unknown as { last: string; hashes: Record<string, string | null>; stopReason: string };
    expect(res.stopReason).toBe('end_turn');
    expect(res.last).toBe('Which file did you mean?');
    expect(res.hashes['notes/a.md']).toBeNull();
  });

  it('`say` with a `session` goes on in that same session, and the agent gets the words exactly', async () => {
    const { r, m, w } = await setup({ default: [{ ask: 'Which file?' }, { say: 'Done.', write: [{ path: 'notes/a.md', text: 'x' }] }] });
    const first = (await w.perform(turn(r), recorder().ctx)) as unknown as { session: string };
    const say = 'Use notes/a.md — the “short” one.';
    const second = (await w.perform(turn(r, { fresh: false, session: first.session, say }), recorder().ctx)) as unknown as { session?: string; hashes: Record<string, string | null> };
    const ps = await prompts(m.record);
    expect(ps).toHaveLength(2);
    expect(ps[1]!.sessionId).toBe(first.session);
    expect(ps[1]!.prompt).toBe(say);
    expect(second.hashes['notes/a.md']).not.toBeNull();
  });

  it('reports its live story while it works: the session first, then words, tools and usage', async () => {
    const { r, w } = await setup({ default: [{ tool: 'Read notes', context: { used: 5000, size: 200000 }, say: 'Done.', write: [{ path: 'notes/a.md', text: 'x' }] }] });
    const rec = recorder();
    await w.perform(turn(r), rec.ctx);
    const kinds = rec.progress.map((p) => p.kind);
    expect(kinds[0]).toBe('session');
    expect(kinds).toContain('text');
    expect(kinds).toContain('tool');
    expect(kinds).toContain('usage');
    for (const p of rec.progress) expect(['session', 'text', 'tool', 'usage', 'plan', 'notice'], JSON.stringify(p)).toContain(p.kind);
    expect(rec.progress.find((p) => p.kind === 'usage')).toMatchObject({ used: 5000, size: 200000 });
  });

  it('a permission request goes to the person, and their choice goes back to the agent', async () => {
    for (const [pick, want] of [
      ['allow', 'allow'],
      ['reject', 'reject'],
    ] as const) {
      const { r, m, w } = await setup({ default: [{ permission: 'Run npm install', write: [{ path: 'notes/a.md', text: 'x' }] }] });
      const rec = recorder({ choose: () => pick });
      await w.perform(turn(r), rec.ctx);
      expect(rec.permissions).toHaveLength(1);
      expect(rec.permissions[0]!.title).toContain('Run npm install');
      expect(rec.permissions[0]!.options.map((o) => o.id).sort()).toEqual(['allow', 'reject']);
      const out = (await transcript(m.record)).find((x) => x.kind === 'permission');
      expect(out?.outcome, pick).toEqual({ outcome: 'selected', optionId: want });
    }
  });

  it('a permission nobody can answer any more is cancelled for the agent, never answered for the person', async () => {
    const { r, m, w } = await setup({ default: [{ permission: 'Delete the repo', write: false }] });
    const rec = recorder({ choose: () => undefined });
    await w.perform(turn(r), rec.ctx);
    const out = (await transcript(m.record)).find((x) => x.kind === 'permission');
    expect(out?.outcome).toEqual({ outcome: 'cancelled' });
  });

  it('Stop cancels the turn through ACP and the effect settles quickly', async () => {
    const { r, m, w } = await setup({ default: [{ hang: true }] });
    const rec = recorder();
    const p = w.perform(turn(r), rec.ctx).then(
      (x) => x as { stopReason?: string },
      () => undefined,
    );
    await new Promise((x) => setTimeout(x, 500));
    const t0 = Date.now();
    rec.abort();
    const res = await p;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(res === undefined || res.stopReason === 'cancelled', 'a cancelled turn never reads as finished work').toBe(true);
    expect((await transcript(m.record)).some((x) => x.kind === 'cancelled'), 'the agent was told to cancel').toBe(true);
  });

  it('an agent process that dies mid-turn fails the effect; it does not hang or read as done', async () => {
    const { r, w } = await setup({ default: [{ crash: 7 }] });
    const t0 = Date.now();
    const res = await w.perform(turn(r), recorder().ctx).then(
      (x) => x as { stopReason?: string; error?: string },
      (e: unknown) => ({ rejected: String(e) }),
    );
    expect(Date.now() - t0).toBeLessThan(15_000);
    if (!('rejected' in res)) expect(res.stopReason !== 'end_turn' || typeof res.error === 'string').toBe(true);
  });

  it('an ACP error on the prompt fails the turn with the agent’s message', async () => {
    const { r, w } = await setup({ default: [{ error: 'model overloaded' }] });
    const res = await w.perform(turn(r), recorder().ctx).then(
      (x) => JSON.stringify(x),
      (e: unknown) => String(e),
    );
    expect(res).toContain('model overloaded');
  });

  it('runs where the instance works: a turn with a worktree cwd writes there, not in the run checkout', async () => {
    const { r, w } = await setup({ default: [{ write: [{ path: 'notes/a.md', text: 'in the worktree' }] }] });
    const wt = join(r.root, '.work', 'wt');
    r.git('worktree', 'add', '-q', '-b', 'fb/wt', wt);
    const res = (await w.perform(turn(r, { cwd: wt }), recorder().ctx)) as unknown as { hashes: Record<string, string | null> };
    expect(res.hashes['notes/a.md']).not.toBeNull();
    expect(r.has('notes/a.md')).toBe(false);
  });
});
