import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Api from '../../src/runs/api';

const listRuns = vi.fn();
vi.mock('../../src/runs/api', async (orig) => ({ ...(await orig<typeof Api>()), listRuns }));

describe('the runs list (store.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a read that fails under load marks runs unreachable only until the next read works', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined });
    const run = { rid: 'r1', runId: 'run-1', title: 'One', state: 'running', open: 0, createdAt: '2026-12-03T00:00:00.000Z' };
    listRuns.mockRejectedValueOnce(new Error('The Gateway is busy.')).mockResolvedValue([run]);
    const { LIST_EVERY_MS, runsStore, startRuns } = await import('../../src/runs/store');
    startRuns({ currentRid: () => undefined, toast: () => undefined, open: () => undefined } as unknown as Parameters<typeof startRuns>[0]);
    await vi.waitFor(() => expect(runsStore().getState().offline).toBe(true));
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS);
    expect(runsStore().getState()).toMatchObject({ offline: false, error: undefined, live: 'open' });
    expect(runsStore().getState().runs.map((r) => r.rid)).toEqual(['r1']);
  });

  it('the next read waits longer while nothing moves: at most 16 s while a run is live, a minute when all settled; failures back off too', async () => {
    const { nextListWait, LIST_EVERY_MS, LIST_QUIET_MAX_MS } = await import('../../src/runs/store');
    expect(nextListWait({ quiet: 0, failures: 0, live: true })).toBe(LIST_EVERY_MS);
    expect(nextListWait({ quiet: 1, failures: 0, live: true })).toBe(LIST_EVERY_MS);
    expect([2, 3, 4, 9].map((quiet) => nextListWait({ quiet, failures: 0, live: true }))).toEqual([8000, 16000, 16000, 16000]);
    expect([2, 3, 4, 5, 9].map((quiet) => nextListWait({ quiet, failures: 0, live: false }))).toEqual([8000, 16000, 32000, LIST_QUIET_MAX_MS, LIST_QUIET_MAX_MS]);
    expect([1, 2, 6].map((failures) => nextListWait({ quiet: 0, failures, live: true }))).toEqual([LIST_EVERY_MS, 8000, LIST_QUIET_MAX_MS]);
  });

  it('polls one read at a time, slows down while nothing moves, and stops while the page is hidden', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('window', {});
    const listeners: Array<() => void> = [];
    const doc = { visibilityState: 'visible', addEventListener: (_: string, f: () => void) => listeners.push(f) };
    vi.stubGlobal('document', doc);
    listRuns.mockReset();
    const done = { rid: 'r1', runId: 'run-1', title: 'One', state: 'done', open: 0, createdAt: '2026-12-03T00:00:00.000Z' };
    // a slow Gateway: each read takes 10 s, longer than the fast wait
    listRuns.mockImplementation(() => new Promise((r) => setTimeout(() => r([{ ...done }]), 10_000)));
    const { startRuns } = await import('../../src/runs/store');
    startRuns({ currentRid: () => undefined, toast: () => undefined, open: () => undefined } as unknown as Parameters<typeof startRuns>[0]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // 4 s fixed + 10 s per read, never two at once; growing waits up to a minute: far fewer than one per 4 s
    const fiveMinutes = listRuns.mock.calls.length;
    expect(fiveMinutes).toBeGreaterThan(3);
    expect(fiveMinutes).toBeLessThan(12);
    doc.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const hidden = listRuns.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(listRuns.mock.calls.length).toBe(hidden);
    // shown again: read at once
    doc.visibilityState = 'visible';
    for (const f of listeners) f();
    expect(listRuns.mock.calls.length).toBe(hidden + 1);
  });
});
