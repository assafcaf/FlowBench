/**
 * The node's state on its machine (ADR-0065): `node.key`, its Ed25519 private key (0600), made once
 * and kept; and `fleet.json`, the Fleet it enrolled with (0600): its URL, its key and that key's
 * pinned fingerprint, and this machine's id. Nothing else, and no token: every connection is a
 * challenge the node signs.
 *
 * A key file that does not parse is a named fault and is never overwritten: a new key is a new
 * machine to Fleet.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { KeyFault, keyFromPem, machineIdOf, newKeyPem, newNonce, type SigningKey } from '@flowbench/fleet';
import { z } from 'zod';

export const NODE_KEY_FILE = 'node.key';
export const PIN_FILE = 'fleet.json';

export class IdentityFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityFault';
  }
}

const exists = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'EEXIST';

/**
 * This machine's key from `dir`, made when there is none. The key is written whole to a file of its
 * own and then linked into place, so two runs at once end with one key, and none reads half of it.
 */
export async function loadIdentity(dir: string): Promise<SigningKey> {
  const path = join(dir, NODE_KEY_FILE);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const draft = `${path}.${newNonce()}.new`;
  try {
    await fs.writeFile(draft, newKeyPem(), { mode: 0o600, flag: 'wx' });
    await fs.link(draft, path);
  } catch (e) {
    if (!exists(e)) throw e;
  } finally {
    await fs.rm(draft, { force: true });
  }
  const text = await fs.readFile(path, 'utf8');
  try {
    return keyFromPem(text);
  } catch (e) {
    if (e instanceof KeyFault) throw new IdentityFault(`${NODE_KEY_FILE} in ${dir} is not a valid key; FlowBench will not replace it because that would change this machine's identity. Restore it, or move it aside to enrol as a new machine.`);
    throw e;
  }
}

const hex64 = z.string().regex(/^[0-9a-f]{64}$/u);
/** The Fleet this node enrolled with: what `fleet.json` holds (R4: proven when written and read). */
export const FleetPin = z
  .strictObject({ url: z.url({ protocol: /^https?$/u }), fingerprint: hex64, fleetPublicKey: z.string().min(1).max(2000), machine: hex64 })
  .refine((p) => safeId(p.fleetPublicKey) === p.fingerprint, { error: "Fleet's key does not match its pinned fingerprint" });
export type FleetPin = z.infer<typeof FleetPin>;

function safeId(pem: string): string | undefined {
  try {
    return machineIdOf(pem);
  } catch {
    return undefined;
  }
}

/** Writes `fleet.json` (0600) whole: to a file of its own, then renamed over the old one. */
export async function savePin(dir: string, pin: FleetPin): Promise<void> {
  const p = FleetPin.safeParse(pin);
  if (!p.success) throw new IdentityFault(`The Fleet pin cannot be kept: ${p.error.issues[0]?.message ?? 'unknown'}.`);
  const draft = join(dir, `${PIN_FILE}.${newNonce()}.new`);
  try {
    await fs.writeFile(draft, `${JSON.stringify(p.data, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await fs.rename(draft, join(dir, PIN_FILE));
  } finally {
    await fs.rm(draft, { force: true });
  }
}

/** The pinned Fleet from `dir`, or undefined when this node has not enrolled. */
export async function readPin(dir: string): Promise<FleetPin | undefined> {
  let text: string;
  try {
    text = await fs.readFile(join(dir, PIN_FILE), 'utf8');
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return undefined;
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new IdentityFault(`${PIN_FILE} in ${dir} is not JSON. Enrol this machine again.`);
  }
  const p = FleetPin.safeParse(json);
  if (!p.success) throw new IdentityFault(`${PIN_FILE} in ${dir} cannot be read (${p.error.issues[0]?.message ?? 'unknown'}). Enrol this machine again.`);
  return p.data;
}
