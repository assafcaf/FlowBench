/**
 * The deployment shape is a versioned contract too (ADR-0055 item 5). The compose files, the
 * environment variables they set and the folders they mount change with FlowBench, and a running
 * `docker compose up --watch` keeps the setup it started with while it rebuilds images and syncs
 * sources. A service that runs newer code under that older setup quietly loses what the setup gave
 * it (a mount, a variable), so it refuses to serve instead, and says what to do.
 *
 * - `DEPLOYMENT_VERSION` is the shape this code expects. Any change to compose*.yaml or
 *   .env*.example bumps it (`check:standard deployment` refuses a change without one), and
 *   compose.yaml passes the same number to every service as `FLOWBENCH_DEPLOYMENT`.
 * - `FLOWBENCH_COMMIT` is the commit an image was built from (a build argument, also its
 *   `io.flowbench.commit` label); each service names it in `/readyz` as `build`.
 *
 * Off containers (npm scripts, tests) nothing sets `FLOWBENCH_DEPLOYMENT`, and nothing is checked.
 * A FlowBench image always sets `FLOWBENCH_OWN` (ADR-0054), so a container started by a compose
 * file from before this rule (no `FLOWBENCH_DEPLOYMENT`) counts as deployment 0: an old setup.
 */
import { createServer, type Server } from 'node:http';
import { HEALTH_PATHS, type Readiness, type ServiceError } from '@flowbench/contracts';

/** The deployment shape this code expects. Bump it with any change to compose*.yaml or .env*.example. */
export const DEPLOYMENT_VERSION = 2;

/** The variable compose sets on every service: the deployment shape it started them with. */
export const DEPLOYMENT_VAR = 'FLOWBENCH_DEPLOYMENT';
/** Set by every FlowBench image (the folders its entrypoint gives the service's user): this runs in one. */
const IMAGE_VAR = 'FLOWBENCH_OWN';
/** The variable an image carries: the commit it was built from. */
export const COMMIT_VAR = 'FLOWBENCH_COMMIT';

/** What this process knows about how it was deployed. */
export interface Deployment {
  /** The shape the environment was set up for; undefined off containers. */
  readonly setUp: number | undefined;
  /** The commit the image was built from; undefined when nobody named one. */
  readonly build: string | undefined;
}

/** Reads the two variables; a value that is not a whole number is reported by `deploymentProblem`. */
export function deploymentOf(env: Readonly<Record<string, string | undefined>>): Deployment & { readonly raw: string | undefined } {
  const raw = env[DEPLOYMENT_VAR] ?? (env[IMAGE_VAR] !== undefined ? '0' : undefined);
  const commit = env[COMMIT_VAR]?.trim();
  return {
    raw,
    setUp: raw !== undefined && /^\d+$/u.test(raw.trim()) ? Number(raw.trim()) : undefined,
    build: commit !== undefined && commit.length > 0 && commit !== 'unknown' ? commit : undefined,
  };
}

/**
 * Why this process must not serve under the setup it was started with, in plain words, or
 * undefined when it may. `expected` is this code's `DEPLOYMENT_VERSION`.
 */
export function deploymentProblem(env: Readonly<Record<string, string | undefined>>, expected: number = DEPLOYMENT_VERSION): string | undefined {
  const d = deploymentOf(env);
  if (d.raw === undefined) return undefined;
  if (d.setUp === undefined) return `${DEPLOYMENT_VAR} is "${d.raw}", not a deployment version. Start FlowBench with npm run docker:up (or npm run docker:dev) from its folder.`;
  if (d.setUp < expected)
    return `FlowBench was updated but started with its old setup (deployment ${String(d.setUp)}, this code needs ${String(expected)}): run npm run docker:dev (or npm run docker:up) again.`;
  if (d.setUp > expected)
    return `FlowBench's setup is newer than this service's code (deployment ${String(d.setUp)}, this code knows ${String(expected)}): its image is older than the checkout. Run npm run docker:up (or npm run docker:dev) again, which builds the images.`;
  return undefined;
}

/** The readiness answer of a service that refuses to serve: not ready, with the reason. */
export function refusedReadiness(service: string, version: string, reason: string, build: string | undefined): Readiness {
  return { service, version, ready: false, checks: [{ name: 'deployment', ok: false, reason }], ...(build !== undefined ? { build } : {}) };
}

/**
 * Serves only the refusal, on the port the service would have served on: `/livez` answers (the
 * process is up, so it is not restarted in a loop), `/readyz` is not ready and says why, every other
 * request is refused (503) with the same words, so the Gateway, Settings and the web app show them.
 */
export function serveRefusal(o: { service: string; version: string; reason: string; build: string | undefined; host: string; port: number }): Promise<Server> {
  const error: ServiceError = { code: 'unavailable', message: o.reason, retryable: false };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === HEALTH_PATHS.live) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === HEALTH_PATHS.ready) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify(refusedReadiness(o.service, o.version, o.reason, o.build)));
      return;
    }
    if ((req.headers.accept ?? '').includes('text/html')) {
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' }).end(refusalPage(o.reason));
      return;
    }
    res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify(error));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      resolve(server);
    });
  });
}

const escape = (s: string): string => s.replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** The one page a browser gets from a web app that refuses to serve. */
function refusalPage(reason: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>FlowBench needs a restart</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">FlowBench needs a restart</h1><p>${escape(reason)}</p></body></html>`;
}

/** What a composition root passes to `refuseOldSetup`. */
export interface RefuseOptions {
  /** The service's name in `/readyz` ("engine"). */
  readonly service: string;
  readonly version: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Its settings prefix ("FLOWBENCH_ENGINE_"): `<prefix>HOST` and `<prefix>PORT` name where it serves. */
  readonly prefix: string;
  readonly host: string;
  readonly port: number;
  /** One log line. */
  readonly log: (what: string) => void;
  /** When to stop serving the refusal: SIGTERM or SIGINT unless given. */
  readonly until?: Promise<unknown>;
}

/**
 * Called first by every service's composition root, before its configuration is read (the setup
 * the configuration comes from is what is in question). When the setup is older or newer than this
 * code it logs the reason, serves only the refusal (`serveRefusal`) until SIGTERM or SIGINT, and
 * answers true: the caller returns without starting the service. Otherwise it answers false.
 */
export async function refuseOldSetup(o: RefuseOptions): Promise<boolean> {
  const reason = deploymentProblem(o.env);
  if (reason === undefined) return false;
  o.log(reason);
  const portText = o.env[`${o.prefix}PORT`];
  const port = portText !== undefined && /^\d+$/u.test(portText) ? Number(portText) : o.port;
  const server = await serveRefusal({ service: o.service, version: o.version, reason, build: deploymentOf(o.env).build, host: o.env[`${o.prefix}HOST`] ?? o.host, port });
  await (o.until ?? signalled());
  await new Promise((resolve) => server.close(resolve));
  return true;
}

/** Resolves on the first SIGTERM or SIGINT `proc` hears. */
export function signalled(proc: { once(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown } = process): Promise<void> {
  return new Promise((resolve) => {
    proc.once('SIGTERM', resolve);
    proc.once('SIGINT', resolve);
  });
}
