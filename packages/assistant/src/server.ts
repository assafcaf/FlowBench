/**
 * The Assistant as a process (docs/assistant-spec.md AS1): it opens its own database, ends the
 * turns a stopped process left running (AS11), then listens. Shutdown stops listening, stops every
 * turn and waits for each to write its end, ends every stream, then closes the database. Nothing here
 * reads `process`: the composition root (`main.ts`) passes in the configuration, the token, the
 * turn runner, the clock, the randomness and the timers, so all of it is tested in one process.
 */
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { Probe, Build } from '@flowbench/contracts';
import { urlOf } from '@flowbench/service-node';
import { Assistant } from './assistant.js';
import type { AssistantConfig } from './config.js';
import { diskFiles, type Files } from './files.js';
import { assistantApi } from './http.js';
import { AssistantStore } from './store.js';
import { StreamHub } from './stream.js';
import type { AgentChecker, TurnRunner } from './turns.js';

export const DATABASE_FILE = 'assistant.db';
/** The empty folder an agent check starts the agent in, under the data folder. */
export const CHECK_FOLDER = 'check';

/** The check's folder under `dataDir`, made when first asked for. */
export const checkFolder =
  (dataDir: string): (() => Promise<string>) =>
  async () => {
    const d = join(dataDir, CHECK_FOLDER);
    await mkdir(d, { recursive: true });
    return d;
  };

export interface ProcessDeps {
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  token: string;
  runner: TurnRunner;
  /** Starts the configured agent and reads what it offers (AS18; `acpCheck` in `checkFolder`). */
  check: AgentChecker;
  /** Whether the agent's program can be started here (the `runner` readiness check). */
  runnerReady: () => Promise<Probe>;
  now: () => number;
  id: () => string;
  after: (ms: number, f: () => void) => () => void;
  report: (what: string, error: unknown) => void;
  /** For tests: the files; default the data folder. */
  files?: Files;
  heartbeatMs?: number;
}

export interface RunningAssistant {
  url: string;
  assistant: Assistant;
  store: AssistantStore;
  /** How many turns a stopped process had left running, ended at start. */
  recovered: number;
  close(): Promise<void>;
}

export async function startAssistant(cfg: AssistantConfig, d: ProcessDeps): Promise<RunningAssistant> {
  const store = new AssistantStore(join(cfg.dataDir, DATABASE_FILE));
  try {
    const hub = new StreamHub((c, after, limit) => store.events(c, after, limit), d.report, d.heartbeatMs);
    const assistant = new Assistant({
      store,
      hub,
      runner: d.runner,
      check: d.check,
      files: d.files ?? diskFiles(cfg.dataDir),
      profiles: cfg.profiles,
      servers: cfg.servers,
      maxTurns: cfg.maxTurns,
      turnDeadlineMs: cfg.turnDeadlineMs,
      questionDeadlineMs: cfg.questionDeadlineMs,
      now: d.now,
      id: d.id,
      after: d.after,
      report: d.report,
    });
    const recovered = assistant.recover();
    const storeProbe = (): Probe => {
      try {
        store.ping();
        return { name: 'store', ok: true };
      } catch (e) {
        return { name: 'store', ok: false, reason: `The Assistant database failed: ${e instanceof Error ? e.message : String(e)}` };
      }
    };
    const server = createServer(assistantApi({ assistant, hub, token: d.token, report: d.report, probes: async () => [storeProbe(), await d.runnerReady()], ...(d.build !== undefined ? { build: d.build } : {}), ...(d.pending !== undefined ? { pending: d.pending } : {}) }));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, cfg.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    let closing: Promise<void> | undefined;
    return {
      url: urlOf(server.address()),
      assistant,
      store,
      recovered,
      close: () =>
        (closing ??= (async () => {
          const stopped = new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
          });
          await assistant.close();
          hub.close();
          server.closeAllConnections();
          await stopped;
          store.close();
        })()),
    };
  } catch (e) {
    store.close();
    throw e;
  }
}
