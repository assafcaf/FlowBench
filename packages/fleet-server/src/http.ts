/**
 * Fleet's HTTP API (`fleet-api/1`): `node:http`, no framework (ADR-0020). Every request is proven
 * at the door, in this order (ADR-0064, the same as the engine's, ADR-0055; step 3 is ADR-0065, as
 * amended by ADR-0066):
 *
 * 1. every answer names the contract it is in;
 * 2. `/livez` and `/readyz` need no token;
 * 3. the two open entry points, where what is sent is the credential: `POST /v1/enrol` (the
 *    enrolment code), matched exactly by method and path: its contract, then its handler, and no
 *    token is read; and the WebSocket upgrade on `NODE_LINK_PATH` (the handshake);
 * 4. the token says which client is asking (401 when it is neither's), so without a token any
 *    other path, known or not, is 401 and never 404 (FL5);
 * 5. the contract, for that client, before any route is looked up;
 * 6. the route (404, 405);
 * 7. whether the route is that client's (403);
 * 8. the route's handler.
 *
 * Upgrades never reach this handler: `nodelink-socket.ts` answers them in the same order, with the
 * same refusals (`noToken`, `contractProblem`, `nothingAt`): the open link path and its contract,
 * else the token (401), then the contract (400), then 404, since no route here takes an upgrade.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, FLEET_API_SERVICE, HEALTH_PATHS, HTTP_STATUS, Hello, NODE_LINK_CONTRACT, check, fail, readiness, welcome, type Build, type Probe, type ServiceError } from '@flowbench/contracts';
import { ANSWERED, error, header, readBody, send, wrongMethod, type Answered } from '@flowbench/service-node';
import { CLIENT_NAMES, allowed, clientOf, type FleetClient, type Tokens } from './auth.js';

export const FLEET_VERSION = '0.1.0';
/** What Fleet speaks, named on /readyz (ADR-0055). */
export const FLEET_SPEAKS = [FLEET_API_CONTRACT, NODE_LINK_CONTRACT] as const;
/** The largest request body Fleet reads, as JSON text in UTF-8. */
export const FLEET_BODY_BYTES = 1024 * 1024;

/** One route of the API: later slices add theirs through `FleetDeps.routes`. */
export type FleetRoute = ClosedRoute | OpenRoute;

/** A route for Fleet's clients, each known by its token. */
export interface ClosedRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  /** The clients this route answers; another known client gets 403. */
  clients: readonly FleetClient[];
  /** Answers the request; `client` is the one its token belongs to, never what the request says. */
  handle: (req: IncomingMessage, res: ServerResponse, client: FleetClient) => Promise<Answered>;
}

/** A route that takes no token, because what it is sent is the credential (ADR-0065, FL5). */
export interface OpenRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  clients: 'open';
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<Answered>;
}

const isOpen = (r: FleetRoute): r is OpenRoute => r.clients === 'open';
const isClosed = (r: FleetRoute): r is ClosedRoute => r.clients !== 'open';

export interface ApiOptions {
  tokens: Tokens;
  routes: readonly FleetRoute[];
  /** Readiness checks (the store). */
  probes: () => Probe[];
  /** The commit this service's image was built from, named in `/readyz` (ADR-0055). */
  build?: Build;
  report: (what: string, error: unknown) => void;
}

const refused = (res: ServerResponse, status: 401 | 403, message: string): Answered => send(res, status, fail('refused', message).error);

/**
 * A refusal with the status it is sent at. The status travels with the error, never looked up from
 * its code: `HTTP_STATUS.refused` is 422, but the door's token refusal is 401.
 */
export interface Refusal {
  status: number;
  error: ServiceError;
}

/** Step 4: no known token. The door and every upgrade send this. */
export const noToken = (): Refusal => ({ status: 401, error: fail('refused', 'Sign in: Fleet answers only the Gateway and the engine.').error });

/** Step 6: nothing at this path. */
export const nothingAt = (method: string, path: string): Refusal => ({ status: HTTP_STATUS.not_found, error: fail('not_found', `There is nothing at ${method} ${path}.`).error });

/**
 * What is wrong with the contract `contract` (a `CONTRACT_HEADER`'s value) that `client` names, for
 * a service that speaks `speaks`; undefined when Fleet speaks it. Always `incompatible`.
 */
export function contractProblem(contract: string | undefined, service: string, speaks: string, client: string): ServiceError | undefined {
  if (contract === undefined) return fail('incompatible', `Name your contract in the ${CONTRACT_HEADER} header; Fleet speaks ${speaks}.`).error;
  const hello = welcome({ service, contract, client, capabilities: [] }, speaks);
  return hello.ok ? undefined : hello.error;
}

/** `POST /v1/hello`, for both clients: a token cannot say hello as the other client. */
export const helloRoute: ClosedRoute = {
  method: 'POST',
  path: '/v1/hello',
  clients: ['gateway', 'engine'],
  async handle(req, res, client) {
    const body = await readBody(req, res, FLEET_BODY_BYTES);
    if (body === ANSWERED) return body;
    const h = check(Hello, body.json);
    if (!h.ok) return error(res, h.error);
    if (h.value.client !== client) {
      const other: FleetClient = client === 'gateway' ? 'engine' : 'gateway';
      return refused(res, 403, `This token is ${CLIENT_NAMES[client]}'s; it cannot say hello as ${h.value.client === other ? CLIENT_NAMES[other] : `"${h.value.client}"`}.`);
    }
    const a = welcome(h.value, FLEET_API_CONTRACT);
    return a.ok ? send(res, 200, a) : send(res, HTTP_STATUS.incompatible, a);
  },
};

/** The request handler for `http.createServer`. */
export function fleetApi(o: ApiOptions): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    // 1. ADR-0055: every answer names the contract it is in, errors included
    res.setHeader(CONTRACT_HEADER, FLEET_API_CONTRACT);
    handle(o, req, res).catch((e: unknown) => {
      o.report(`${req.method ?? '?'} ${req.url ?? '?'}`, e);
      if (!res.headersSent) void send(res, 500, { code: 'unavailable', message: 'Fleet failed while answering. It is in the Fleet log; try again.', retryable: true });
      else res.destroy();
    });
  };
}

async function handle(o: ApiOptions, req: IncomingMessage, res: ServerResponse): Promise<Answered> {
  const path = new URL(req.url ?? '/', 'http://fleet').pathname;
  const method = req.method ?? 'GET';

  // 2. the probes need no token and no contract
  if (path === HEALTH_PATHS.live && method === 'GET') return send(res, 200, { live: true });
  if (path === HEALTH_PATHS.ready && method === 'GET') {
    const r = readiness('fleet', FLEET_VERSION, o.probes(), FLEET_SPEAKS, o.build);
    if (!r.ok) throw new Error(r.error.message);
    return send(res, r.value.ready ? 200 : 503, r.value);
  }

  // 3. FL5: an open route, matched exactly; it reads no token, but still names its contract
  const open = o.routes.filter(isOpen).find((r) => r.path === path && r.method === method);
  if (open !== undefined) {
    const spoken = contractOf(req, res, 'node');
    return spoken === ANSWERED ? spoken : open.handle(req, res);
  }

  // 4. FL3: an unknown token is 401, and the answer never holds what was sent
  const client = clientOf(o.tokens, req);
  if (client === undefined) {
    const r = noToken();
    return send(res, r.status, r.error);
  }

  // 5. the contract, for the client the token names (never the request): before any route is looked up
  const spoken = contractOf(req, res, client);
  if (spoken === ANSWERED) return spoken;

  // 6. the route
  const at = o.routes.filter((r) => r.path === path);
  if (at.length === 0) {
    const r = nothingAt(method, path);
    return send(res, r.status, r.error);
  }
  const route = at.filter(isClosed).find((r) => r.method === method);
  if (route === undefined) return wrongMethod(res, [...new Set(at.map((r) => r.method))].join(', '));

  // 7. FL3: a known token on another client's route is 403, naming whose route it is
  if (!allowed(route.clients, client)) return refused(res, 403, `This route is for ${route.clients.map((c) => CLIENT_NAMES[c]).join(' and ')}; ${CLIENT_NAMES[client]}'s token cannot use it.`);

  // 8. the handler
  return route.handle(req, res, client);
}

/** The contract the request names, for `client`: `true` when Fleet speaks it, else answered `incompatible`. */
function contractOf(req: IncomingMessage, res: ServerResponse, client: string): true | Answered {
  const problem = contractProblem(header(req, CONTRACT_HEADER), FLEET_API_SERVICE, FLEET_API_CONTRACT, client);
  return problem === undefined ? true : error(res, problem);
}
