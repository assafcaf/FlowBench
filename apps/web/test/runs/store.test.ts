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
});
