/**
 * The one way the app calls its local server (packages/studio, mounted on the Vite dev server
 * under /__flowbench/claude): fetch, read the JSON answer, and turn a failed call into a
 * ServerError in plain words. Each caller keeps its own wording through CallOptions.
 */

export const BASE = '/__flowbench/claude';

export type Fetch = typeof fetch;

/** A failed call, in plain words (the server's own `error` when it sent one). */
export class ServerError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly output?: string,
  ) {
    super(message);
  }
}

/** The answer's common fields: `ok: false` and `error` say the call failed. */
/** `message` is a Gateway error's (a request the Gateway refused before passing it on). */
type Answer = { ok?: boolean; error?: string; message?: string; output?: string } & Record<string, unknown>;

export interface CallOptions {
  /** The message when the server does not answer at all (status 0). Unset: fetch's own error is thrown as is (an abort too). */
  unreachable?: string;
  /** The message when the answer is not JSON. Unset: the parse error is thrown as is. */
  notJson?: (status: number) => string;
  /** The message when the server failed without an `error` of its own. */
  failed?: (status: number) => string;
  /** Which `ok` field counts as a failure: `false` (the default), anything but `true`, or none (only the HTTP status). */
  ok?: 'not-false' | 'true' | 'ignore';
}

const answered = (status: number) => `The server answered ${status}.`;

/** fetch, with "does not answer" in plain words when `unreachable` is given. */
export async function reach(url: string, init: RequestInit | undefined, fetchFn: Fetch, unreachable?: string): Promise<Response> {
  try {
    return await fetchFn(url, init);
  } catch (e) {
    if (unreachable === undefined) throw e;
    throw new ServerError(unreachable, 0);
  }
}

/** Calls `url` and returns its JSON answer; throws a ServerError when the call failed. */
export async function call<T>(url: string, init: RequestInit | undefined, fetchFn: Fetch = fetch, o: CallOptions = {}): Promise<T> {
  const r = await reach(url, init, fetchFn, o.unreachable);
  let j: Answer | undefined;
  if (o.notJson) {
    try {
      j = (await r.json()) as Answer;
    } catch {
      /* not JSON: an older server, or a static build */
    }
    if (!j) throw new ServerError(o.notJson(r.status), r.status);
  } else j = (await r.json()) as Answer;
  const okFails = o.ok === 'true' ? j.ok !== true : o.ok === 'ignore' ? false : j.ok === false;
  if (!r.ok || okFails) throw new ServerError(j.error ?? (typeof j.message === 'string' ? j.message : undefined) ?? (o.failed ?? answered)(r.status), r.status, j.output);
  return j as T;
}

/** What to show for a failed call: the server's own words, or `fallback` for anything else. */
export const errorText = (e: unknown, fallback: string): string => (e instanceof ServerError ? e.message : fallback);

export const JSON_HEADERS = { 'content-type': 'application/json' };
/** A JSON request body. */
export const send = (method: string, body: unknown): RequestInit => ({ method, headers: JSON_HEADERS, body: JSON.stringify(body) });
