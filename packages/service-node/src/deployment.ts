/**
 * The deployment shape is a versioned contract too (ADR-0055 item 5). The compose files, the
 * environment variables they set and the folders they mount change with FlowBench, and a running
 * `docker compose up --watch` keeps the setup it started with while it rebuilds images and syncs
 * sources. A service that runs newer code under that older setup may miss what the new setup gives
 * it (a mount, a variable), so it starts no new work under it. It is never down for it (QA P16-1):
 * it answers every read, lets work in flight finish, refuses only commands that start or change
 * work (`deployment-pending`), and names the fix on /readyz (`pending`) for the web app's banner.
 * Only a service that cannot start at all under that setup serves the refusal alone.
 *
 * - `DEPLOYMENT_VERSION` is the shape this code expects. Any change to compose*.yaml or
 *   .env*.example bumps it (`check:standard deployment` refuses a change without one), and
 *   compose.yaml passes the same number to every service as `FLOWBENCH_DEPLOYMENT`.
 * - `FLOWBENCH_COMMIT` is the commit an image was built from (a build argument, also its
 *   `io.flowbench.commit` label); each service names it in `/readyz` as `image` (and `build`).
 * - `FLOWBENCH_CODE_FILE` (dev mode only) names a synced file holding the commit of the checkout
 *   the code was synced from: `npm run docker:dev` writes it, so `/readyz` names the code a service
 *   runs (`code`), which moves ahead of its image between rebuilds.
 *
 * Off containers (npm scripts, tests) nothing sets `FLOWBENCH_DEPLOYMENT`, and nothing is checked.
 * A FlowBench image always sets `FLOWBENCH_OWN` (ADR-0054), so a container started by a compose
 * file from before this rule (no `FLOWBENCH_DEPLOYMENT`) counts as deployment 0: an old setup.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { HEALTH_PATHS, REASONS, UPDATE_PENDING, buildFields, type Build, type Readiness, type ServiceError } from '@flowbench/contracts';

/** The deployment shape this code expects. Bump it with any change to compose*.yaml or .env*.example. */
export const DEPLOYMENT_VERSION = 6;

/** The variable compose sets on every service: the deployment shape it started them with. */
export const DEPLOYMENT_VAR = 'FLOWBENCH_DEPLOYMENT';
/** Set by every FlowBench image (the folders its entrypoint gives the service's user): this runs in one. */
const IMAGE_VAR = 'FLOWBENCH_OWN';
/** The variable an image carries: the commit it was built from. */
export const COMMIT_VAR = 'FLOWBENCH_COMMIT';
/** Dev mode: the synced file that holds the commit of the checkout the code came from. */
export const CODE_FILE_VAR = 'FLOWBENCH_CODE_FILE';

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * The commits this process runs, read now (the synced code moves while it runs): its image's, and
 * its code's from `FLOWBENCH_CODE_FILE` when that names one, else the image's.
 */
export function buildOf(env: Readonly<Record<string, string | undefined>>, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): Build {
  const image = deploymentOf(env).build;
  const file = env[CODE_FILE_VAR];
  let code: string | undefined;
  if (file !== undefined && file !== '') {
    try {
      const said = read(file).trim();
      code = COMMIT.test(said) ? said : undefined;
    } catch {
      // not written yet (docker:dev writes it): the image's commit is all that is known
      code = undefined;
    }
  }
  const runs = code ?? image;
  return { ...(image !== undefined ? { image } : {}), ...(runs !== undefined ? { code: runs } : {}) };
}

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
  if (d.setUp === undefined) return `${DEPLOYMENT_VAR} is "${d.raw}", not a deployment version. Start FlowBench with npm run update from its folder.`;
  if (d.setUp < expected)
    return `FlowBench was updated but started with its old setup (deployment ${String(d.setUp)}, this code needs ${String(expected)}): run npm run update in FlowBench's folder, which starts it again with the new setup.`;
  if (d.setUp > expected)
    return `FlowBench's setup is newer than this service's code (deployment ${String(d.setUp)}, this code knows ${String(expected)}): its image is older than the checkout. Run npm run update in FlowBench's folder, which builds the images.`;
  return undefined;
}

/**
 * While the code runs ahead of (or behind) its setup: the reason in full, for the log, and nothing
 * else changes until a request asks for new work. Undefined when the setup is this code's.
 */
export function updatePending(env: Readonly<Record<string, string | undefined>>, expected: number = DEPLOYMENT_VERSION): string | undefined {
  return deploymentProblem(env, expected);
}

/** What a service answers a command that would start or change work while an update waits (QA P16-1). */
export function pendingRefusal(): ServiceError {
  return { code: 'unavailable', message: UPDATE_PENDING, retryable: false, reason: REASONS.deploymentPending };
}

/** `/readyz`'s `pending` while an update waits, else nothing: spread into the readiness answer. */
export const pendingField = (pending: string | undefined): { pending?: string } => (pending !== undefined ? { pending: UPDATE_PENDING } : {});

/** The readiness answer of a service that refuses to serve: not ready, with the reason. */
export function refusedReadiness(service: string, version: string, reason: string, build: Build): Readiness {
  return { service, version, ready: false, checks: [{ name: 'deployment', ok: false, reason }], ...buildFields(build) };
}

/**
 * Serves only the refusal, on the port the service would have served on: `/livez` answers (the
 * process is up, so it is not restarted in a loop), `/readyz` is not ready and says why, every other
 * request is refused (503) with the same words, so the Gateway, Settings and the web app show them.
 */
export function serveRefusal(o: { service: string; version: string; reason: string; build: Build; host: string; port: number }): Promise<Server> {
  const error: ServiceError = { code: 'unavailable', message: o.reason, retryable: false, reason: REASONS.deployment };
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

/** What a composition root passes to `checkSetup`. */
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
 * Called first by every service's composition root. When the setup is this code's it answers
 * undefined. When an update waits it logs why and answers the words: the service starts as usual
 * and refuses only new work (`pendingRefusal`, QA P16-1). A setup it cannot read at all (not a
 * number) is refused outright: the service serves only that refusal until it is stopped.
 */
export async function checkSetup(o: RefuseOptions): Promise<{ pending: string | undefined } | 'refused'> {
  const d = deploymentOf(o.env);
  const reason = deploymentProblem(o.env);
  if (reason === undefined) return { pending: undefined };
  if (d.setUp === undefined) {
    await cannotStart(o, reason);
    return 'refused';
  }
  o.log(`${reason} Until then this service answers reads and starts no new work.`);
  return { pending: reason };
}

/** Serves only the refusal (`serveRefusal`) until SIGTERM or SIGINT: the setup can't be read at all. */
async function cannotStart(o: RefuseOptions, reason: string): Promise<void> {
  o.log(reason);
  const portText = o.env[`${o.prefix}PORT`];
  const port = portText !== undefined && /^\d+$/u.test(portText) ? Number(portText) : o.port;
  const server = await serveRefusal({ service: o.service, version: o.version, reason, build: buildOf(o.env), host: o.env[`${o.prefix}HOST`] ?? o.host, port });
  await (o.until ?? signalled());
  await new Promise((resolve) => server.close(resolve));
}

/** Resolves on the first SIGTERM or SIGINT `proc` hears. */
export function signalled(proc: { once(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown } = process): Promise<void> {
  return new Promise((resolve) => {
    proc.once('SIGTERM', resolve);
    proc.once('SIGINT', resolve);
  });
}
