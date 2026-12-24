/**
 * The `Drafts` port over HTTP: the Gateway's Registry door (`POST /v1/registry`, `draft.get` and
 * `draft.save`), called as the person whose grant this server was given (docs/workflow-tools-spec.md
 * §3, WT8–WT13). Every answer is proven before it is
 * used (R4), a refusal travels on with its code, and the grant is read from its file on each call
 * and never written into an answer, an error or a log (SE2).
 */
import {
  CLIENT_HEADER,
  CONTRACT_HEADER,
  GATEWAY_CONTRACT,
  IDEMPOTENCY_HEADER,
  ProtectedPart,
  type RegistryCall,
  ServiceErrorSchema,
  readAnswer,
  fail,
  ok,
  type Result,
  REASONS,
  refusedFor,
  asServiceError,
} from '@flowbench/contracts';
import { readSecretFile } from '@flowbench/service-node';
import { z } from 'zod';
import type { DraftRead, Drafts } from './drafts.js';
import type { Doc } from './toolset.js';

/** The name this server gives itself to the Gateway (`flowbench-client`). */
export const CLIENT_NAME = 'assistant-tools';

/** WTA2: an answer is at most 5 MiB: the Registry's 4 MiB document, with room for its envelope. */
export const ANSWER_MAX_BYTES = 5 * 1024 * 1024;

const Revision = z.number().int().min(1);
/** `draft.get`: the Registry's `Draft`, of which the tools need the revision and the document. */
export const DraftAnswer = z.looseObject({ revision: Revision, doc: z.record(z.string(), z.unknown()), protected: z.array(z.unknown()).optional() });
/** `draft.save`: the Registry's `ProjectSummary`, of which the tools need the new revision. */
export const SaveAnswer = z.looseObject({ revision: Revision });

export interface GatewayDraftsOptions {
  /** The Gateway's base URL, without a trailing slash. */
  url: string;
  /** The person's grant, read on each call. */
  grant: () => Promise<Result<string>>;
  /** How long one request may take, in ms (WTA3). */
  timeoutMs: number;
  /** WT18 (ADR-0067): read and save this proposal instead of the project's draft. */
  proposal?: string;
}

/** A grant read from its file on use (ADR-0023); a file that cannot be used is named, never shown. */
export function grantFromFile(path: string, posix: boolean): () => Promise<Result<string>> {
  return async () => {
    try {
      return ok(await readSecretFile(path, posix));
    } catch (e) {
      return fail('unavailable', `The grant file cannot be used: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

export function gatewayDrafts(o: GatewayDraftsOptions): Drafts {
  return {
    async read(project: string): Promise<Result<DraftRead>> {
      const r = await call(o, o.proposal === undefined ? { type: 'draft.get', v: 1, body: { project } } : { type: 'proposal.get', v: 1, body: { project, proposal: o.proposal } }, {});
      if (!r.ok) return r;
      const a = readAnswer(DraftAnswer, r.value);
      if (!a.ok) return broken(o.url, 'a draft', a.error.message);
      // tolerant (ADR-0055): a part of a kind this server does not know is left out of describe; the Registry still keeps it
      const parts = (a.value.protected ?? []).flatMap((p) => {
        const part = ProtectedPart.safeParse(p);
        return part.success ? [part.data] : [];
      });
      return ok({ doc: a.value.doc, revision: a.value.revision, ...(parts.length === 0 ? {} : { protected: parts }) });
    },

    async save(project: string, doc: Doc, expectedRevision: number, idempotencyKey: string): Promise<Result<{ revision: number }>> {
      const body = { project, expectedRevision, doc };
      const r = await call(o, o.proposal === undefined ? { type: 'draft.save', v: 1, body } : { type: 'proposal.save', v: 1, body: { ...body, proposal: o.proposal } }, { [IDEMPOTENCY_HEADER]: idempotencyKey });
      if (!r.ok) return r;
      const a = readAnswer(SaveAnswer, r.value);
      return a.ok ? ok({ revision: a.value.revision }) : broken(o.url, 'a save', a.error.message);
    },
  };
}

async function call(o: GatewayDraftsOptions, request: RegistryCall, headers: Record<string, string>): Promise<Result<unknown>> {
  const g = await o.grant();
  if (!g.ok) return g;
  let res: Response;
  try {
    res = await fetch(`${o.url}/v1/registry`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', authorization: `Bearer ${g.value}`, [CONTRACT_HEADER]: GATEWAY_CONTRACT, [CLIENT_HEADER]: CLIENT_NAME },
      signal: AbortSignal.timeout(o.timeoutMs),
      body: JSON.stringify(request),
    });
  } catch (e) {
    return fail('unavailable', `The Gateway at ${o.url} does not answer: ${message(e)}. Try again.`);
  }
  const text = await readBounded(res);
  if (!text.ok) return broken(o.url, `HTTP ${String(res.status)}`, text.error.message);
  let json: unknown;
  try {
    json = JSON.parse(text.value);
  } catch {
    return broken(o.url, `HTTP ${String(res.status)}`, 'its answer is not JSON');
  }
  return res.ok ? ok(json) : refusal(o.url, res.status, json);
}

/** The answer's text, read up to ANSWER_MAX_BYTES (R5): a longer one is refused, never cut. Shared with the run tools. */
export async function readBounded(res: Response): Promise<Result<string>> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > ANSWER_MAX_BYTES) {
    await res.body?.cancel();
    return fail('unavailable', `it is longer than ${String(ANSWER_MAX_BYTES)} bytes`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (res.body !== null) {
      // bounded by the size: every chunk adds to it, and leaving the loop cancels the stream
      for await (const part of res.body) {
        const chunk: unknown = part;
        if (!(chunk instanceof Uint8Array)) return fail('unavailable', 'its body is not bytes');
        size += chunk.byteLength;
        if (size > ANSWER_MAX_BYTES) return fail('unavailable', `it is longer than ${String(ANSWER_MAX_BYTES)} bytes`);
        chunks.push(chunk);
      }
    }
  } catch (e) {
    return fail('unavailable', `it broke off: ${message(e)}`);
  }
  return ok(Buffer.concat(chunks).toString('utf8'));
}

/** The Gateway's own refusal, proven; anything else is its fault, named. */
function refusal(url: string, status: number, body: unknown): Result<never> {
  const e = readAnswer(ServiceErrorSchema, body);
  if (!e.ok) return broken(url, `HTTP ${String(status)}`, e.error.message);
  // WT11: the grant itself was refused: it ended or was revoked; the person must start again
  if (refusedFor(e.value, REASONS.session)) return fail('refused', 'The Gateway refused this conversation\'s grant: it has ended or was revoked. Tell the person; a new conversation gets a new grant.');
  return { ok: false, error: asServiceError(e.value) };
}

function broken(url: string, what: string, why: string): Result<never> {
  return fail('unavailable', `The Gateway at ${url} answered ${what} with something ${GATEWAY_CONTRACT} does not allow: ${why}.`);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
