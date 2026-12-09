/**
 * Fleet's process, put together: its store in its own data folder and its HTTP API. `main.ts`
 * calls this with the real machine; tests call it on port 0 with a temporary folder.
 *
 * Order at start: Fleet's key is read (or made, ADR-0058), the store opens, and only then does it
 * listen. At shutdown: stop listening, then close the store.
 */
import { createServer, type Server } from 'node:http';
import { urlOf } from '@flowbench/service-node';
import type { Tokens } from './auth.js';
import type { FleetConfig } from './config.js';
import { enrolRoutes } from './enrol.js';
import { loadFleetKey } from './fleet-key.js';
import { fleetApi, helloRoute, type FleetRoute } from './http.js';
import { openStore } from './store.js';

export interface FleetDeps {
  /** The two clients' tokens, already read from their files and proven different. */
  tokens: Tokens;
  /** Routes besides the built-in ones: how later slices plug in theirs. */
  routes?: readonly FleetRoute[];
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: string;
  /** The clock, in ms since the epoch (default `Date.now`); tests pass their own. */
  now?: () => number;
  report: (what: string, error: unknown) => void;
}

export interface RunningFleet {
  /** Where it listens, `http://host:port`. */
  url: string;
  /** Fleet's key's fingerprint, which every enrolment code carries and every node pins. */
  fingerprint: string;
  /** Stops listening, then closes the store. */
  close(): Promise<void>;
}

export async function startFleet(cfg: Pick<FleetConfig, 'dataDir' | 'host' | 'port'>, d: FleetDeps): Promise<RunningFleet> {
  const key = await loadFleetKey(cfg.dataDir);
  const store = openStore(cfg.dataDir);
  let url = '';
  const enrol = enrolRoutes({ store, key, now: d.now ?? Date.now, url: () => url, report: d.report });
  const server: Server = createServer(
    fleetApi({ tokens: d.tokens, routes: [helloRoute, ...enrol, ...(d.routes ?? [])], probes: () => [store.probe()], ...(d.build !== undefined ? { build: d.build } : {}), report: d.report }),
  );
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, cfg.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (e) {
    store.close();
    throw e;
  }
  url = urlOf(server.address());
  return {
    url,
    fingerprint: key.id,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
      store.close();
    },
  };
}
