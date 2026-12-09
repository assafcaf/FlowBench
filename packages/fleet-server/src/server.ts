/**
 * Fleet's process, put together: its store in its own data folder and its HTTP API. `main.ts`
 * calls this with the real machine; tests call it on port 0 with a temporary folder.
 *
 * Order at start: Fleet's key is read (or made, ADR-0065), the store opens, and only then does it
 * listen, for requests and for node links (ADR-0066). At shutdown: end every node link, stop
 * listening, then close the store.
 */
import { createServer, type Server } from 'node:http';
import type { Build } from '@flowbench/contracts';
import { NODE_OFFLINE_SECONDS } from '@flowbench/fleet';
import { urlOf } from '@flowbench/service-node';
import type { Tokens } from './auth.js';
import type { FleetConfig } from './config.js';
import { enrolRoutes } from './enrol.js';
import { loadFleetKey } from './fleet-key.js';
import { fleetApi, helloRoute, type FleetRoute } from './http.js';
import { machineRoutes } from './machines.js';
import { DEFAULT_HANDSHAKE_MS, nodeLinks } from './nodelink-socket.js';
import type { LinkRecord } from './nodelink.js';
import { openStore } from './store.js';

export interface FleetDeps {
  /** The two clients' tokens, already read from their files and proven different. */
  tokens: Tokens;
  /** Routes besides the built-in ones: how later slices plug in theirs. */
  routes?: readonly FleetRoute[];
  /** The commit this process's image was built from (`FLOWBENCH_COMMIT`), named in `/readyz`. */
  build?: Build;
  /** The clock, in ms since the epoch (default `Date.now`); tests pass their own. */
  now?: () => number;
  /** How long a node link has to be welcomed (default 10 s, FL13). */
  handshakeMs?: number;
  /** How long a machine may be silent before it is offline (default 30 s, FL14). */
  offlineMs?: number;
  /** Told of each node-link record after it is kept (tests wait on it, R8). */
  kept?: (r: LinkRecord) => void;
  report: (what: string, error: unknown) => void;
}

export interface RunningFleet {
  /** Where it listens, `http://host:port`. */
  url: string;
  /** Fleet's key's fingerprint, which every enrolment code carries and every node pins. */
  fingerprint: string;
  /** Ends every node link, stops listening, then closes the store. */
  close(): Promise<void>;
}

export async function startFleet(cfg: Pick<FleetConfig, 'dataDir' | 'host' | 'port'>, d: FleetDeps): Promise<RunningFleet> {
  const key = await loadFleetKey(cfg.dataDir);
  const store = openStore(cfg.dataDir);
  let url = '';
  const now = d.now ?? Date.now;
  const enrol = enrolRoutes({ store, key, now, url: () => url, report: d.report });
  const machines = machineRoutes({ store, now, offlineMs: d.offlineMs ?? NODE_OFFLINE_SECONDS * 1000 });
  const server: Server = createServer(
    fleetApi({ tokens: d.tokens, routes: [helloRoute, ...enrol, ...machines, ...(d.routes ?? [])], probes: () => [store.probe()], ...(d.build !== undefined ? { build: d.build } : {}), report: d.report }),
  );
  const links = nodeLinks({ store, key, tokens: d.tokens, now, handshakeMs: d.handshakeMs ?? DEFAULT_HANDSHAKE_MS, report: d.report, ...(d.kept !== undefined ? { kept: d.kept } : {}) });
  server.on('upgrade', (req, socket, head) => {
    links.upgrade(req, socket, head);
  });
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
      links.close();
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
