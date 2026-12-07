import { createHash, randomBytes } from 'node:crypto';

export const CODE_TTL_MINUTES = 15;

/** What Fleet stores for an enrolment code: only its hash, expiry and whether it was used. */
export interface CodeRecord {
  readonly hash: string;
  readonly expiresAt: number;
  readonly used: boolean;
}

export type Redeemed = { ok: true; record: CodeRecord } | { ok: false; reason: 'wrong' | 'expired' | 'used' };

const hashOf = (code: string): string => createHash('sha256').update(code).digest('hex');

export function issueCode(now: number): { code: string; record: CodeRecord } {
  const code = randomBytes(12).toString('base64url');
  return { code, record: { hash: hashOf(code), expiresAt: now + CODE_TTL_MINUTES * 60_000, used: false } };
}

export function redeemCode(record: CodeRecord, code: string, now: number): Redeemed {
  if (hashOf(code) !== record.hash) return { ok: false, reason: 'wrong' };
  if (record.used) return { ok: false, reason: 'used' };
  if (now > record.expiresAt) return { ok: false, reason: 'expired' };
  return { ok: true, record: { ...record, used: true } };
}
