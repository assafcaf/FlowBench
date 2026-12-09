/**
 * Fleet's own Ed25519 key (`fleet.key` in its data folder, 0600), made at first start and kept
 * (ADR-0065). Its fingerprint, `machineIdOf` of its public key, travels in every enrolment code,
 * and the node pins it; Fleet signs every enrolment and every handshake challenge with it.
 *
 * A key file that does not parse is a named fault and is never overwritten: a new key would make
 * every enrolled node refuse this Fleet.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { KeyFault, keyFromPem, newKeyPem, newNonce, type SigningKey } from '@flowbench/fleet';

export const FLEET_KEY_FILE = 'fleet.key';

export class FleetKeyFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FleetKeyFault';
  }
}

const exists = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'EEXIST';

/**
 * Fleet's key from `dataDir`, made when there is none. The key is written whole to a file of its
 * own and then linked into place, so two starts at once end with one key, and none reads half of it.
 */
export async function loadFleetKey(dataDir: string): Promise<SigningKey> {
  const path = join(dataDir, FLEET_KEY_FILE);
  await fs.mkdir(dataDir, { recursive: true });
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
    if (e instanceof KeyFault) throw new FleetKeyFault(`${FLEET_KEY_FILE} in ${dataDir} is not a valid key (${e.message}); Fleet will not replace it, because every enrolled node has pinned it. Restore it from a backup.`);
    throw e;
  }
}
