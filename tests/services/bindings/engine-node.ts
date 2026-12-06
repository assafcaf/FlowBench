/**
 * The engine's workers and log store on one machine (`@flowbench/engine-node`), in the shapes the
 * suites take (sut.ts: WorkerFactory, LogStoreBackend). Everything here is a choice of how a test
 * places a run, written down so no suite depends on it silently:
 *   - the run's folder and its checkout are the test's repository, and its base is that
 *     repository's HEAD when the worker is made (the work test commits after that, and counts);
 *     work is pinned to that base unless the test pins another (F3);
 *   - no agent runs here: a turn is refused with a named error (the agent suite needs the ACP turn
 *     runner, which is P4's, and binds it when it lands);
 *   - scripts get no project variables, only what engine-node passes from the machine (W17);
 *   - bash is FLOWBENCH_BASH or `bash` on PATH, Python is what engine-node finds (W19).
 * The store's lines are proven against engine/1 as they are read (R4).
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { checkEvent, type EngineEvent } from '@flowbench/contracts';
import { TEST_HARNESS, TEST_PLACE } from '@flowbench/testkit';
import { SqliteLogStore, findPython, nodeWorkers } from '@flowbench/engine-node';
import type { LogStoreBackend, WorkerFactory } from '../sut.js';

const tools = { platform: process.platform, bash: process.env['FLOWBENCH_BASH'] ?? 'bash', python: findPython() };

/** The one factory engine-node offers: every effect kind but `turn`, in a place made from `root`. */
export const engineNodeWorkers: WorkerFactory = (o) => {
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: o.root, encoding: 'utf8' }).trim();
  const w = nodeWorkers({
    // the run's own files and worktrees sit beside the checkout, as in the engine's workspace (ADR-0022)
    place: { runId: 'run-w', files: join(o.root, '.work', 'runs', 'run-w'), checkout: o.root, worktrees: join(o.root, '.work', 'wt'), base, start: base },
    runner: () => Promise.reject(new Error('no agent turn runner is bound in these tests (it is P4’s)')),
    tools,
    env: {},
  });
  // the run these workers serve began from `base`; a test that pins another place passes its own
  const pinned = { harness: TEST_HARNESS, place: { ...TEST_PLACE, base } };
  return { perform: (e, ctx) => w.perform(e, { ...ctx, pinned: ctx.pinned ?? pinned }) };
};

/** engine-node's SQLite log store, one database per test folder. */
export const engineNodeSqlite: LogStoreBackend = {
  name: 'SQLite (engine-node)',
  persistent: true,
  open: (dir) => {
    const s = new SqliteLogStore(join(dir, 'engine.sqlite'));
    return Promise.resolve({
      load: async (runId: string): Promise<EngineEvent[]> =>
        (await s.load(runId)).map((raw, i) => {
          const e = checkEvent(raw);
          if (!e.ok) throw new Error(`line ${String(i + 1)} of run ${runId} is not engine/1: ${e.error.message}`);
          return e.value;
        }),
      append: (runId: string, events: EngineEvent[]) => s.append(runId, events),
      close: () => {
        s.close();
        return Promise.resolve();
      },
    });
  },
};
