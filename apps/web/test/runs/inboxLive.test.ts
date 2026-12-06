/**
 * The Inbox reads what needs you from the same live fold the run page shows (ADR-0050 follow-up,
 * QA P6): a resume heard on the stream clears the request from the Inbox in the same update that
 * redraws the run page, with no list read in between, and nothing is hidden before the run says so.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as Api from '../../src/runs/api';
import type * as Talks from '../../src/runs/talks';
import type { NeedsItem, RunSummary, RunView, TranscriptLine } from '../../src/runs/api';

type Now = { summary: RunSummary; run: RunView; lines: TranscriptLine[] };
const halt: NeedsItem = { id: 'halt7', rid: 'r1', kind: 'halt', key: 'main.write', step: 'Writer', question: 'Writer halted', answers: [{ id: 'retry', label: 'Retry' }], show: [], since: '2026-12-06T10:00:00.000Z' } as NeedsItem;
const summary = (open: number, state: string): RunSummary => ({ rid: 'r1', runId: 'run-1', workflow: 'ship', folder: '/repos/notes', folderName: 'notes', state, open, startedAt: '2026-12-06T09:00:00.000Z', project: 'p1' }) as unknown as RunSummary;
const viewOf = (items: NeedsItem[], state: string): RunView => ({ ...summary(items.filter((i) => !i.answered).length, state), items, steps: [], lanes: [] }) as unknown as RunView;

let now: Now = { summary: summary(1, 'needs-you'), run: viewOf([halt], 'needs-you'), lines: [] };
const changed: Array<() => void> = [];
/** The run page's read of a run: the fold as it is, unless a test holds it in flight. */
let read = (): Promise<{ run: RunView; lines: TranscriptLine[] }> => Promise.resolve({ run: now.run, lines: now.lines });
const listRuns = vi.fn(() => Promise.resolve([now.summary]));
const source = {
  now: () => now,
  // the fold as the page used to read it alone
  foldOf: () => ({ view: () => ({ run: now.run, lines: now.lines }) }),
  follow: (_rid: string, _signal: AbortSignal, onEvent: () => void) => {
    changed.push(onEvent);
    return new Promise<void>(() => undefined);
  },
};
vi.mock('../../src/runs/api', async (orig) => ({
  ...(await orig<typeof Api>()),
  listRuns,
  runsSource: () => source,
  getRun: () => read(),
  followLaunches: () => undefined,
}));
vi.mock('../../src/runs/talks', async (orig) => ({ ...(await orig<typeof Talks>()), listTalks: () => Promise.resolve([]) }));

describe('the Inbox and the run page read one live fold', () => {
  it('a resume heard on the stream clears the Inbox request in the same update as the run page, with no read of the list', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined });
    const { runsStore, startRuns, loadView } = await import('../../src/runs/store');
    const { inboxGroups, inboxCount } = await import('../../src/runs/inboxModel');
    startRuns({ currentRid: () => 'r1', toast: () => undefined, open: () => undefined } as unknown as Parameters<typeof startRuns>[0]);
    await vi.waitFor(() => expect(runsStore().getState().items['r1']).toHaveLength(1));
    await loadView('r1');
    const inbox = () => inboxCount(inboxGroups(runsStore().getState().runs, runsStore().getState().items, () => 'P1'));
    expect(inbox()).toBe(1);
    expect(changed.length).toBeGreaterThan(0);
    const reads = listRuns.mock.calls.length;

    // every update the store makes: the page and the Inbox must agree in each one
    const seen: Array<{ page: number; inbox: number }> = [];
    const off = runsStore().subscribe((s) => {
      seen.push({ page: s.view?.run?.items.filter((i) => !i.answered).length ?? -1, inbox: inboxCount(inboxGroups(s.runs, s.items, () => 'P1')) });
    });
    // the engine resumes the run: the halt is answered elsewhere, the run works again
    now = { summary: summary(0, 'running'), run: viewOf([{ ...halt, answered: { answer: 'retry', label: 'Retry', at: '2026-12-06T10:01:00.000Z', by: 'elsewhere' } }], 'running'), lines: [] };
    for (const f of changed) f();
    off();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x) => x.page === x.inbox)).toBe(true);
    expect(seen.at(-1)).toEqual({ page: 0, inbox: 0 });
    expect(runsStore().getState().runs[0]).toMatchObject({ state: 'running', open: 0 });
    expect(listRuns.mock.calls.length).toBe(reads);
  });

  it('a read of the run that was in flight while the stream moved on never draws the older run over the newer one', async () => {
    const { runsStore, loadView } = await import('../../src/runs/store');
    const { inboxGroups, inboxCount } = await import('../../src/runs/inboxModel');
    const inbox = () => inboxCount(inboxGroups(runsStore().getState().runs, runsStore().getState().items, () => 'P1'));
    // the run halts again, heard live
    now = { summary: summary(1, 'needs-you'), run: viewOf([halt], 'needs-you'), lines: [] };
    for (const f of changed) f();
    expect(inbox()).toBe(1);
    // the page reads the run; the engine resumes it while that read is still on its way
    const stale = { run: now.run, lines: now.lines };
    let answer: (v: typeof stale) => void = () => undefined;
    read = () => new Promise((r) => (answer = r));
    const loading = loadView('r1');
    now = { summary: summary(0, 'running'), run: viewOf([{ ...halt, answered: { answer: 'retry', label: 'Retry', at: '2026-12-06T10:02:00.000Z', by: 'elsewhere' } }], 'running'), lines: [] };
    for (const f of changed) f();
    answer(stale);
    await loading;
    expect(runsStore().getState().view?.run?.items.filter((i) => !i.answered)).toHaveLength(0);
    expect(inbox()).toBe(0);
  });
});
