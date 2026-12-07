/** The engine contract's checks: worker results against their effect, and log lines read back. */
import { describe, expect, it } from 'vitest';
import { Control, EMPTY_PLAN, RunPriority, STDERR_MAX, checkEvent, checkResult, fail, issuesText, readEngineEvent, stderrEnd, welcome, type EffectInput } from '../src/index.js';

const snapshot: EffectInput = { kind: 'snapshot', inst: 'main:a', paths: ['out.md'] };

describe('checkResult', () => {
  it('passes a result of the effect\'s kind and shape', () => {
    expect(checkResult(snapshot, { kind: 'snapshot', hashes: { 'out.md': null } })).toEqual({ ok: true, value: { kind: 'snapshot', hashes: { 'out.md': null } } });
  });
  it('refuses a result of another kind, naming both', () => {
    const r = checkResult(snapshot, { kind: 'commit' });
    expect(r.ok ? '' : r.error.message).toBe('A snapshot effect was answered with a commit result.');
  });
  it('refuses a result that is no result at all', () => {
    const r = checkResult(snapshot, { kind: 'snapshot', hashes: { 'out.md': 3 } });
    expect(r.ok ? '' : r.error.code).toBe('invalid');
  });
});

describe('checkEvent', () => {
  const started = {
    type: 'RunStarted',
    contract: 'engine/1.0',
    runId: 'r1',
    plan: EMPTY_PLAN,
    project: 'p1',
    versionHash: 'h',
    harness: `sha256:${'0'.repeat(64)}`,
    place: { repo: 'r', base: 'a'.repeat(40), branch: 'b' },
    bindings: [],
    workflow: 'main',
    inputs: {},
    params: {},
    secrets: {},
    seq: 1,
    at: '2026-01-01T00:00:01.000Z',
  };
  it('passes a valid line, keeping its place', () => {
    const r = checkEvent(started);
    expect(r.ok && r.value.seq).toBe(1);
  });
  it('reads a log started at every earlier minor, and one with a dress (engine/1.4)', () => {
    expect(checkEvent({ ...started, contract: 'engine/1.1', layout: 2 }).ok).toBe(true);
    expect(checkEvent({ ...started, contract: 'engine/1.4', layout: 2, dress: { hash: `sha256:${'1'.repeat(64)}`, effects: 3 } }).ok).toBe(true);
  });
  it('refuses what is not an object', () => {
    expect(checkEvent('RunStarted')).toMatchObject({ ok: false, error: { message: 'A log line is not an object.' } });
    expect(checkEvent(null)).toMatchObject({ ok: false });
  });
  it('refuses a line without a place in the log', () => {
    expect(checkEvent({ ...started, seq: 0 })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(checkEvent({ ...started, at: 'yesterday' })).toMatchObject({ ok: false });
  });
  it('refuses, in plain words, a run folder layout it does not know: must-understand, never read as an older layout (ADR-0055 item 1)', () => {
    expect(checkEvent({ ...started, layout: 3 }).ok).toBe(true);
    for (const r of [checkEvent({ ...started, layout: 4 }), readEngineEvent({ ...started, layout: 4 })]) {
      expect(r.ok ? '' : r.error.message).toContain('This run was started by a newer engine (layout 4): update FlowBench.');
    }
  });
  it('refuses a body that is no event', () => {
    const r = checkEvent({ ...started, type: 'Nonsense' });
    expect(r.ok ? '' : r.error.message).toMatch(/^type:/);
  });
});

describe('envelope details', () => {
  it('names the service a hello asked for when the service\'s own version cannot be read', () => {
    const r = welcome({ service: 'engine', contract: 'engine/1.0', client: 'web', capabilities: [] }, 'not a version');
    expect(r.ok ? '' : r.error.message).toBe('The web app speaks engine/1.0, and the engine does not speak engine at all (it speaks not a version). Check that the web app is pointed at the engine.');
  });
  it('carries details when given', () => {
    expect(fail('invalid', 'x', { n: 1 }).error.details).toEqual({ n: 1 });
  });
  it('says how many more issues there are past the first three', () => {
    const issues = [1, 2, 3, 4, 5].map((n) => ({ path: [`f${String(n)}`], message: 'bad' }));
    expect(issuesText(issues)).toBe('f1: bad; f2: bad; f3: bad; and 2 more');
    expect(issuesText([{ path: [], message: 'bad' }])).toBe('the request: bad');
  });
});

describe('stderrEnd (ADR-0051)', () => {
  it('keeps text that fits and was not cut as written', () => {
    expect(stderrEnd('one\ntwo', false)).toBe('one\ntwo');
  });

  it('keeps the end of text past the bound from a whole line, after a line that says words came before', () => {
    const r = stderrEnd(`${'a'.repeat(STDERR_MAX)}\nlast`, false);
    expect(r).toBe('…\nlast');
  });

  it('drops the partial first line of a tail that was already cut, even when it fits', () => {
    expect(stderrEnd('ret-value\nnext line', true)).toBe('…\nnext line');
  });

  it('a cut tail with no line break keeps nothing of it but the mark', () => {
    expect(stderrEnd('ret-value', true)).toBe('…');
  });

  it('never gives more than the bound, with the cut right after a line break', () => {
    const text = `${'b'.repeat(STDERR_MAX - 3)}\n${'c'.repeat(STDERR_MAX)}\nend\n`;
    for (const cut of [false, true]) expect(stderrEnd(text, cut).length).toBeLessThanOrEqual(STDERR_MAX);
  });
});

describe('run controls (ADR-0060)', () => {
  it('a control command sets one change or undoes one, never both or neither', () => {
    expect(Control.safeParse({ change: { what: 'pause', paused: true }, key: 'k' }).success).toBe(true);
    expect(Control.safeParse({ undo: 3, key: 'k' }).success).toBe(true);
    const both = Control.safeParse({ change: { what: 'pause', paused: true }, undo: 3, key: 'k' });
    expect(both.success ? '' : issuesText(both.error.issues)).toContain('never both or neither');
    expect(Control.safeParse({ key: 'k' }).success).toBe(false);
  });
  it('a priority from a newer engine is refused with what to do', () => {
    const r = RunPriority.safeParse('urgent');
    expect(r.success ? '' : issuesText(r.error.issues)).toContain('This run has the priority "urgent", which a newer engine sets: update FlowBench.');
  });
});
