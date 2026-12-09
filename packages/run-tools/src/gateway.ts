/**
 * The `Runs` port over HTTP: one run's events and its `control` command, through the Gateway as
 * the person, with the run talk's grant (GW21). Every answer is proven before it is used (R4); a
 * refusal travels on with its code and words; the grant is read from its file on each call and
 * never written into an answer, an error or a log (SE2).
 */
import {
  CLIENT_HEADER,
  CONTRACT_HEADER,
  CommandAnswer,
  ENGINE_API_LIMITS,
  EventPage,
  GATEWAY_CONTRACT,
  IDEMPOTENCY_HEADER,
  REASONS,
  ServiceErrorSchema,
  asServiceError,
  fail,
  isSkipped,
  ok,
  readAnswer,
  readEngineEvent,
  refusedFor,
  type Control,
  type EngineEvent,
  type Result,
} from '@flowbench/contracts';
import { readBounded } from '@flowbench/workflow-tools';

/** The name these tools give themselves to the Gateway. */
export const CLIENT_NAME = 'run-tools';

/** The most pages of events one read takes: a run's log is bounded (engine bound B1), so this is a guard, never a cut. */
export const MAX_PAGES = 1000;

/** What the tools need of a run, as the person. */
export interface Runs {
  /** Every event of the run, in order (an event type this reader does not know is left out: it changes no control). */
  events(): Promise<Result<EngineEvent[]>>;
  /** One control, set or undone, with a key of its own; answers the log's last seq once it was recorded. */
  control(body: Omit<Control, 'key' | 'via'>, key: string): Promise<Result<{ seq: number }>>;
}

export interface GatewayRunsOptions {
  url: string;
  run: string;
  grant: () => Promise<Result<string>>;
  timeoutMs: number;
}

export function gatewayRuns(o: GatewayRunsOptions): Runs {
  const at = `/v1/runs/${encodeURIComponent(o.run)}`;
  return {
    async events(): Promise<Result<EngineEvent[]>> {
      const out: EngineEvent[] = [];
      let after = 0;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const r = await call(o, 'GET', `${at}/events?after=${String(after)}&limit=${String(ENGINE_API_LIMITS.page)}`);
        if (!r.ok) return r;
        const p = readAnswer(EventPage, r.value);
        if (!p.ok) return broken(o.url, 'a page of events', p.error.message);
        for (const line of p.value.events) {
          const e = readEngineEvent(line);
          if (!e.ok) return broken(o.url, 'a page of events', e.error.message);
          if (!isSkipped(e.value)) out.push(e.value);
          after = e.value.seq;
        }
        if (after >= p.value.last || p.value.events.length === 0) return ok(out);
      }
      return fail('unavailable', `Run ${o.run} has more than ${String(MAX_PAGES)} pages of events; read it on the run page.`);
    },

    async control(body: Omit<Control, 'key' | 'via'>, key: string): Promise<Result<{ seq: number }>> {
      const r = await call(o, 'POST', `${at}/commands`, { type: 'control', body }, { [IDEMPOTENCY_HEADER]: key });
      if (!r.ok) return r;
      const a = readAnswer(CommandAnswer, r.value);
      return a.ok ? ok({ seq: a.value.seq }) : broken(o.url, 'a command', a.error.message);
    },
  };
}

async function call(o: GatewayRunsOptions, method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Result<unknown>> {
  const g = await o.grant();
  if (!g.ok) return g;
  let res: Response;
  try {
    res = await fetch(`${o.url}${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${g.value}`, [CONTRACT_HEADER]: GATEWAY_CONTRACT, [CLIENT_HEADER]: CLIENT_NAME },
      signal: AbortSignal.timeout(o.timeoutMs),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    return fail('unavailable', `The Gateway at ${o.url} does not answer: ${e instanceof Error ? e.message : String(e)}. Try again.`);
  }
  const text = await readBounded(res);
  if (!text.ok) return broken(o.url, `HTTP ${String(res.status)}`, text.error.message);
  let json: unknown;
  try {
    json = JSON.parse(text.value);
  } catch {
    return broken(o.url, `HTTP ${String(res.status)}`, 'its answer is not JSON');
  }
  if (res.ok) return ok(json);
  const e = readAnswer(ServiceErrorSchema, json);
  if (!e.ok) return broken(o.url, `HTTP ${String(res.status)}`, e.error.message);
  if (refusedFor(e.value, REASONS.session)) return fail('refused', "The Gateway refused this turn's grant: it has ended. Tell the person; their next message gets a new one.");
  // GW21: a talk the person opened before run talks could set controls, or about a run that is not theirs, has a draft grant
  if (refusedFor(e.value, REASONS.grantScope)) return fail('refused', 'This talk cannot set controls on the run: it was opened before talks could, or the run is not the person\'s. Tell the person to open a new talk beside the run and say it there.');
  return { ok: false, error: asServiceError(e.value) };
}

function broken(url: string, what: string, why: string): Result<never> {
  return fail('unavailable', `The Gateway at ${url} answered ${what} with something ${GATEWAY_CONTRACT} does not allow: ${why}.`);
}
