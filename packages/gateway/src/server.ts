/**
 * The Gateway as a process (GW1): it opens its own database, says hello to the engine, then
 * listens. Shutdown stops listening, ends every stream, then closes the database. Nothing here
 * reads `process`: the composition root (`main.ts`) passes in the configuration, the engine's
 * token, the Registry, the clock and the randomness, so all of it is tested in one process.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import type { Probe, Build } from '@flowbench/contracts';
import { mintLaunchGrant, urlOf } from '@flowbench/service-node';
import type { GatewayConfig } from './config.js';
import { AssistantLink } from './assistant.js';
import { EngineClient } from './engine.js';
import { Gateway } from './gateway.js';
import { gatewayApi } from './http.js';
import { LauncherLink } from './launcher.js';
import { LiveHub } from './live.js';
import { libraryProbe, type LibraryPort } from './library.js';
import { registryPlans, type RegistryPort } from './registry.js';
import { RegistryFeed } from './registry-feed.js';
import type { CompilerPort } from './dress.js';
import { GatewayStore } from './store.js';

/** The file of the Gateway's database inside its data folder. */
export const DATABASE_FILE = 'gateway.db';
/** GA3: ended sessions are forgotten every hour. */
export const SWEEP_MS = 60 * 60 * 1000;

export interface GatewayDeps {
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  /** The engine's service token (read from its file by the composition root). */
  engineToken: string;
  /** The Assistant's service token, when the configuration names an Assistant. */
  assistantToken?: string;
  /** The key launch grants are signed with, when the configuration names a launcher (ADR-0033). */
  launcherKey?: string;
  /** The Registry: runs start from its published versions (GW5), and people reach it as themselves (GW9). */
  registry: RegistryPort;
  /** The Library, reached at `/v1/library` and checked on /readyz; optional. */
  library?: LibraryPort;
  /** ADR-0056: the Compiler, which plans the harness a run lays down on its own branch. */
  compiler?: CompilerPort;
  now: () => number;
  /** 256 random bits, URL-safe. */
  secret: () => string;
  /** A random UUID. */
  uuid: () => string;
  /** Run `f` every `ms`; the answer stops it. */
  every: (ms: number, f: () => void) => () => void;
  report: (what: string, error: unknown) => void;
  /**
   * A server already listening, whose socket the Gateway takes over in this process instead of
   * binding `cfg.host`:`cfg.port` (`packages/stack`: the port it held from the start, so no other
   * server takes it between choosing it and listening). The Gateway closes it on `close`.
   */
  listenOn?: HttpServer;
}

export interface RunningGateway {
  url: string;
  gateway: Gateway;
  store: GatewayStore;
  close(): Promise<void>;
}

export async function startGateway(cfg: GatewayConfig, d: GatewayDeps): Promise<RunningGateway> {
  const store = new GatewayStore(join(cfg.dataDir, DATABASE_FILE));
  try {
    const engine = new EngineClient(cfg.engineUrl, d.engineToken);
    // an engine of another major is a setup to fix before anyone signs in; one that is not up yet shows on /readyz
    const hello = await engine.hello();
    if (!hello.ok && hello.error.code !== 'unavailable') throw new Error(`The engine at ${cfg.engineUrl} cannot be used: ${hello.error.message}`);
    if (!hello.ok) d.report('The engine does not answer yet; the Gateway starts and reports it on /readyz', new Error(hello.error.message));
    // GW17: every command the Registry accepts through the Gateway wakes the live `registry` topic's readers
    const feed = new RegistryFeed(d.registry, { now: d.now, requestId: d.uuid });
    const registry = feed.watch();
    const plans = registryPlans(registry, { now: d.now, requestId: d.uuid });
    const gateway = new Gateway({ store, engine, plans, registry, ...(d.library ? { library: d.library } : {}), ...(d.compiler ? { compiler: d.compiler } : {}), now: d.now, secret: d.secret, runId: () => `run-${d.uuid()}`, requestId: d.uuid, sessionMs: cfg.sessionMs });
    const storeProbe = (): Probe => {
      try {
        gateway.sweep();
        return { name: 'store', ok: true };
      } catch (e) {
        return { name: 'store', ok: false, reason: `The Gateway database failed: ${e instanceof Error ? e.message : String(e)}` };
      }
    };
    if (cfg.assistant !== undefined && d.assistantToken === undefined) throw new Error('The configuration names an Assistant, and no Assistant service token was passed in.');
    const assistant = cfg.assistant !== undefined && d.assistantToken !== undefined ? new AssistantLink(cfg.assistant.url, d.assistantToken, (p, conversation) => gateway.mintGrant(p, conversation), (p, c) => {
          gateway.openedConversation(p, c);
        }) : undefined;
    if (cfg.launcher !== undefined && d.launcherKey === undefined) throw new Error('The configuration names a launcher, and no launch key was passed in.');
    const launcherKey = d.launcherKey;
    const launcher = cfg.launcher !== undefined && launcherKey !== undefined ? new LauncherLink(cfg.launcher.url, (c) => mintLaunchGrant(launcherKey, c, d.now())) : undefined;
    // GW17: each topic reads its source as the stream's person
    const live = new LiveHub(
      {
        run: (person, runId, after, signal) => gateway.stream(person, runId, after, signal),
        ...(assistant !== undefined ? { assistant: (person: string, conversation: string, after: number, signal: AbortSignal) => assistant.open(person, conversation, after, signal) } : {}),
        ...(launcher !== undefined ? { launch: (person: string, signal: AbortSignal) => launcher.open(person, signal) } : {}),
        registry: (person, after, signal) => feed.open(person, after, signal),
      },
      d.report,
    );
    const server = createServer(
      gatewayApi({
        gateway,
        live,
        report: d.report,
        now: d.now,
        ...(assistant !== undefined ? { assistant } : {}),
        ...(launcher !== undefined ? { launcher } : {}),
        ...(d.build !== undefined ? { build: d.build } : {}),
        ...(d.pending !== undefined ? { pending: d.pending } : {}),
        probes: async () => [storeProbe(), await engine.ready(d.build?.()), await plans.ready(), ...(d.library ? [await libraryProbe(d.library)] : []), ...(assistant !== undefined ? [await assistant.ready(d.build?.())] : [])],
      }),
    );
    const stopSweep = d.every(SWEEP_MS, () => {
      try {
        gateway.sweep();
      } catch (e) {
        d.report('Could not forget ended sessions', e);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      const listening = (): void => {
        server.off('error', reject);
        resolve();
      };
      if (d.listenOn !== undefined) server.listen(d.listenOn, listening);
      else server.listen(cfg.port, cfg.host, listening);
    });
    let closing: Promise<void> | undefined;
    return {
      url: urlOf(server.address()),
      gateway,
      store,
      close: () =>
        (closing ??= (async () => {
          stopSweep();
          const stopped = new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
          });
          live.close();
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
