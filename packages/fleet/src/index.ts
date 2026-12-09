import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto';

export const CODE_TTL_MINUTES = 15;

/** What Fleet stores for an enrolment code: only its hash, expiry and whether it was used. */
export interface CodeRecord {
  readonly hash: string;
  readonly expiresAt: number;
  readonly used: boolean;
}

export type Redeemed = { ok: true; record: CodeRecord } | { ok: false; reason: 'wrong' | 'expired' | 'used' };

/** The only place an enrolment code is hashed: what Fleet stores and looks a code up by. */
export const codeHashOf = (code: string): string => createHash('sha256').update(code).digest('hex');

export function issueCode(now: number): { code: string; record: CodeRecord } {
  const code = randomBytes(12).toString('base64url');
  return { code, record: { hash: codeHashOf(code), expiresAt: now + CODE_TTL_MINUTES * 60_000, used: false } };
}

export function redeemCode(record: CodeRecord, code: string, now: number): Redeemed {
  if (codeHashOf(code) !== record.hash) return { ok: false, reason: 'wrong' };
  if (record.used) return { ok: false, reason: 'used' };
  if (now > record.expiresAt) return { ok: false, reason: 'expired' };
  return { ok: true, record: { ...record, used: true } };
}

/** A fresh, unrepeatable challenge for a node to sign. */
export const newChallenge = (): string => randomBytes(32).toString('base64url');

/** Whether `signature` (base64) is the enrolled Ed25519 key's signature over `challenge`. */
export function verifyChallenge(publicKeyPem: string, challenge: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(challenge), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------- identity (ADR-0065)

/** A key that cannot be used as an identity: not PEM, not Ed25519, or not a private key. */
export class KeyFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyFault';
  }
}

const ed25519 = (key: KeyObject, what: string): KeyObject => {
  if (key.asymmetricKeyType !== 'ed25519') throw new KeyFault(`${what} is a ${key.asymmetricKeyType ?? 'symmetric'} key; FlowBench identities are Ed25519.`);
  return key;
};

/**
 * A machine's id (and Fleet's fingerprint): the SHA-256 of its Ed25519 public key in DER (SPKI),
 * as hex. The DER, not the PEM text, so line endings cannot change an id.
 */
export function machineIdOf(publicKeyPem: string): string {
  let key: KeyObject;
  try {
    key = createPublicKey(publicKeyPem);
  } catch {
    throw new KeyFault('The public key is not a PEM key.');
  }
  const der = ed25519(key, 'The public key').export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/**
 * The exact text each side signs (ADR-0065). Base64url never holds `:`, so no text of one kind can
 * be read as another, and a node's signature never passes as Fleet's.
 */
export type Signed = { role: 'fleet'; nonce: string; challenge?: never } | { role: 'fleet'; nonce: string; challenge: string } | { role: 'node'; challenge: string };

export function signedText(s: Signed): string {
  switch (s.role) {
    case 'node':
      return `node:${s.challenge}`;
    case 'fleet':
      return s.challenge === undefined ? `fleet:${s.nonce}` : `fleet:${s.nonce}:${s.challenge}`;
  }
}

/** A nonce: base64url, 22 to 64 characters (the contracts use the same bound). */
export const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
/** A fresh nonce, one per enrolment and per connection. */
export const newNonce = (): string => randomBytes(32).toString('base64url');

/** A key that can sign: its public half as PEM, its id, and signing as base64. */
export interface SigningKey {
  readonly publicKeyPem: string;
  readonly id: string;
  sign(text: string): string;
}

/** A new Ed25519 private key, PKCS#8 PEM. */
export const newKeyPem = (): string => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

/** The signing key in `privatePem`, or a `KeyFault` naming what is wrong with it. */
export function keyFromPem(privatePem: string): SigningKey {
  let key: KeyObject;
  try {
    key = createPrivateKey(privatePem);
  } catch {
    throw new KeyFault('The key is not a PEM private key.');
  }
  const priv = ed25519(key, 'The key');
  const publicKeyPem = createPublicKey(priv).export({ type: 'spki', format: 'pem' }).toString();
  return { publicKeyPem, id: machineIdOf(publicKeyPem), sign: (text) => sign(null, Buffer.from(text), priv).toString('base64') };
}

// ---------------------------------------------------------------- placement

export interface Machine {
  readonly id: string;
  readonly name: string;
  readonly status: 'online' | 'busy' | 'offline';
  readonly slots: number;
  readonly busy: number;
  readonly harnesses: Readonly<Record<string, { installed: boolean; signedIn: boolean }>>;
  readonly secrets: readonly string[];
  readonly local: boolean;
  readonly offlineSince: string | undefined;
}

export interface Subscription {
  readonly id: string;
  readonly name: string;
  readonly harness: string;
  readonly kind: 'plan' | 'metered';
  readonly state: 'available' | 'near limit' | 'at limit' | "can't tell";
  readonly resetsAt?: string;
}

export interface Step {
  readonly id: string;
  readonly runId: string;
  readonly harness: string;
  readonly secrets: readonly string[];
  readonly pinnedMachine: string | undefined;
  /** The subscription the run was bound to, if any. */
  readonly subscription: string | undefined;
  /** Allowed subscriptions, in order of preference. */
  readonly allowed: readonly string[];
}

export type Placement =
  | { kind: 'placed'; machine: string; login: string }
  | { kind: 'wait'; reason: string }
  | { kind: 'refusal'; reason: string };

const clock = (iso: string): string => iso.slice(11, 16);

/** Capability, then credentials, then capacity, then locality. */
export function place(step: Step, machines: readonly Machine[], subs: readonly Subscription[], _now: string): Placement {
  const refuse = (reason: string): Placement => ({ kind: 'refusal', reason });
  const wait = (reason: string): Placement => ({ kind: 'wait', reason });

  // credentials that could ever serve this step
  const eligible = (step.subscription ? [step.subscription] : step.allowed)
    .map((id) => subs.find((s) => s.id === id && s.harness === step.harness))
    .filter((s): s is Subscription => s !== undefined);
  if (eligible.length === 0) return refuse(`no login for ${step.harness}`);

  // capability
  const pool = step.pinnedMachine ? machines.filter((m) => m.id === step.pinnedMachine) : machines;
  if (pool.length === 0) return refuse('the machine this run is pinned to no longer exists');
  const withHarness = pool.filter((m) => m.harnesses[step.harness]?.installed);
  if (withHarness.length === 0) return refuse(`no machine has ${step.harness} installed`);
  const missing = (m: Machine): string | undefined => (m.local ? undefined : step.secrets.find((s) => !m.secrets.includes(s)));
  const capable = withHarness.filter((m) => missing(m) === undefined);
  if (capable.length === 0) {
    const m = withHarness[0]!;
    return refuse(`${m.name} has no secret ${missing(m)}`);
  }

  // credentials
  const usable = eligible.find((s) => s.state !== 'at limit');
  if (!usable) {
    const first = eligible.map((s) => s.resetsAt).filter((r): r is string => r !== undefined).sort()[0];
    return wait(`all subscriptions for ${step.harness} at limit; first resets ~${first ? clock(first) : 'unknown'}`);
  }

  // capacity
  const up = capable.filter((m) => m.status !== 'offline');
  if (up.length === 0) {
    const m = capable[0]!;
    return wait(m.offlineSince ? `${m.name} offline since ${clock(m.offlineSince)}` : `${m.name} offline`);
  }
  const free = up.filter((m) => m.busy < m.slots);
  if (free.length === 0) {
    const m = up[0]!;
    return wait(`waiting for a slot on ${m.name} (${m.busy}/${m.slots} busy)`);
  }

  // locality
  const chosen = free.find((m) => m.local) ?? free[0]!;
  return { kind: 'placed', machine: chosen.id, login: usable.id };
}

// -------------------------------------------------------------------- queue

export interface QueuedStep {
  readonly id: string;
  readonly enqueuedAt: string;
  readonly needs: string;
}

/** Oldest placeable step first; a blocked step never holds back one behind it. */
export function nextPlaceable<T extends QueuedStep>(queue: readonly T[], canPlace: (s: T) => boolean): T | undefined {
  return [...queue].sort((a, b) => Date.parse(a.enqueuedAt) - Date.parse(b.enqueuedAt)).find(canPlace);
}

// -------------------------------------------------------------------- usage

export const DEFAULT_WINDOWS = [
  { label: '5 h', hours: 5 },
  { label: '7 d', hours: 168 },
] as const;

export function spentInWindow(usage: readonly { at: string; amount: number }[], hours: number, now: number): number {
  const from = now - hours * 3600_000;
  return usage.filter((u) => Date.parse(u.at) > from).reduce((sum, u) => sum + u.amount, 0);
}

export const NEAR_LIMIT_FRACTION = 0.9;

export type SubscriptionState = { state: 'available' } | { state: 'near limit' } | { state: 'at limit'; resetsAt: string } | { state: "can't tell" };

export function subscriptionState(
  input: { spent: number; limit: { window: number; amount: number } | undefined; atLimitUntil: string | undefined; canTell: boolean },
  now: number,
): SubscriptionState {
  if (input.atLimitUntil !== undefined && Date.parse(input.atLimitUntil) > now) return { state: 'at limit', resetsAt: input.atLimitUntil };
  if (!input.canTell) return { state: "can't tell" };
  if (input.limit && input.spent >= input.limit.amount * NEAR_LIMIT_FRACTION) return { state: 'near limit' };
  return { state: 'available' };
}

const LIMIT_TEXT = /usage limit reached(?:\|(\d+))?|hit your limit/i;
const REPROBE_MS = 3600_000;

export function matchLimit(text: string): { limited: false } | { limited: true; resetsAt: string | undefined } {
  const m = LIMIT_TEXT.exec(text);
  if (!m) return { limited: false };
  return { limited: true, resetsAt: m[1] ? new Date(Number(m[1]) * 1000).toISOString() : undefined };
}

/** With no reset time to wait for, probe again an hour after the limit was seen. */
export function reprobeDue(limit: { limitedAt: string; resetsAt: string | undefined }, now: number): boolean {
  return limit.resetsAt === undefined && now - Date.parse(limit.limitedAt) >= REPROBE_MS;
}

// ----------------------------------------------------------------- liveness (FLOW-6, ADR-0066)

/** A machine with no heartbeat for longer than this is offline (US-4). */
export const NODE_OFFLINE_SECONDS = 30;

/** What Fleet knows of a machine's link, in ms since the epoch: all of it undefined before it first linked. */
export interface LinkFacts {
  /** When its last hello or heartbeat arrived. */
  readonly lastSeenAt: number | undefined;
  /** The slots the node offered in its hello. */
  readonly slotsOffered: number | undefined;
  /** The admin's cap, which can only lower the slots (US-7). */
  readonly slotsCap: number | undefined;
  /** The slots in use, from the last heartbeat. */
  readonly slotsUsed: number | undefined;
}

/** The fields of `Machine` that liveness decides, and when the machine was last seen. */
export interface Liveness extends Pick<Machine, 'status' | 'slots' | 'busy' | 'offlineSince'> {
  readonly lastSeen: string | undefined;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * A machine's status, derived whenever it is read from its last heartbeat and the clock; never
 * stored, so it cannot go stale. Offline when never seen, or seen more than `offlineMs` ago; then
 * `offlineSince` is when the window ran out (undefined when never seen). Busy when every slot is
 * in use. Its times are ISO strings, as `place()` reads them.
 */
export function livenessOf(m: LinkFacts, now: number, offlineMs: number = NODE_OFFLINE_SECONDS * 1000): Liveness {
  const offered = m.slotsOffered ?? 0;
  const slots = Math.min(offered, m.slotsCap ?? offered);
  const busy = m.slotsUsed ?? 0;
  if (m.lastSeenAt === undefined) return { status: 'offline', slots, busy, lastSeen: undefined, offlineSince: undefined };
  const lastSeen = iso(m.lastSeenAt);
  if (now - m.lastSeenAt > offlineMs) return { status: 'offline', slots, busy, lastSeen, offlineSince: iso(m.lastSeenAt + offlineMs) };
  return { status: busy >= slots ? 'busy' : 'online', slots, busy, lastSeen, offlineSince: undefined };
}
