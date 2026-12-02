/**
 * The HTTP door every service shares (`node:http`, no framework, ADR-0018): a JSON body read
 * within its bound, JSON answers, the error envelope at its status, and a bearer token compared
 * in constant time. Handlers return `Answered`, so the type checker proves that every path of a
 * handler answered and no request is left hanging.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HTTP_STATUS, fail, type ServiceError } from '@flowbench/contracts';

/** Proof that a request was answered. */
export const ANSWERED = Symbol('answered');
export type Answered = typeof ANSWERED;

/** The SHA-256 digest of a secret: what a token is compared by, so neither its value nor its length leaks. */
export const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** The bearer token of the request, or '' when it carries none. */
export function bearer(req: IncomingMessage): string {
  const auth = req.headers.authorization ?? '';
  return auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
}

/** Whether `given` is the secret whose digest is `want`, in constant time. */
export function sameSecret(given: string, want: Buffer): boolean {
  return timingSafeEqual(digest(given), want);
}

/** One header's value, when it is sent once. */
export function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}

/** The query as an object, for a schema to prove. */
export function query(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams);
}

/** The JSON body, at most `limit` bytes; or the proof that a bad one was answered. */
export async function readBody(req: IncomingMessage, res: ServerResponse, limit: number): Promise<{ json: unknown } | Answered> {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > limit) {
    req.resume();
    return tooLarge(res, limit);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += b.length;
    if (size > limit) return tooLarge(res, limit);
    chunks.push(b);
  }
  try {
    return { json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown };
  } catch {
    return error(res, fail('invalid', 'The body is not JSON.').error);
  }
}

function tooLarge(res: ServerResponse, limit: number): Answered {
  return send(res, 413, { code: 'invalid', message: `The body is larger than ${String(limit)} bytes.`, retryable: false });
}

/** 405, naming the method the path takes. */
export function wrongMethod(res: ServerResponse, allow: string): Answered {
  res.setHeader('allow', allow);
  return send(res, 405, { code: 'invalid', message: `Use ${allow} here.`, retryable: false });
}

/** The error envelope at its code's status. */
export function error(res: ServerResponse, e: ServiceError): Answered {
  return send(res, HTTP_STATUS[e.code], e);
}

/** A JSON answer that no cache keeps. */
export function send(res: ServerResponse, status: number, body: unknown): Answered {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
  res.end(text);
  return ANSWERED;
}

/** Where a server listens, as a URL; a server bound to a pipe or not listening has none. */
export function urlOf(address: AddressInfo | string | null): string {
  if (address === null || typeof address === 'string') throw new Error('The server is not listening on a TCP port.');
  return `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${String(address.port)}`;
}
