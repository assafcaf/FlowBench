/** The node's identity on its machine (ADR-0065): one key, 0600, kept; a pinned Fleet; no token. */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyFromPem, newKeyPem } from '@flowbench/fleet';
import { describe, expect, it } from 'vitest';
import { IdentityFault, NODE_KEY_FILE, PIN_FILE, loadIdentity, readPin, savePin, type FleetPin } from '../src/identity.js';
import { tmp } from './support.js';

const fleet = keyFromPem(newKeyPem());
const pinOf = (machine: string): FleetPin => ({ url: 'http://fleet.example:7433', fingerprint: fleet.id, fleetPublicKey: fleet.publicKeyPem, machine });

describe("the node's key", () => {
  it('is made once and then reused; the file round-trips through keyFromPem', async () => {
    const dir = join(tmp(), 'data');
    const a = await loadIdentity(dir);
    const b = await loadIdentity(dir);
    expect(b.id).toBe(a.id);
    expect(keyFromPem(readFileSync(join(dir, NODE_KEY_FILE), 'utf8')).id).toBe(a.id);
    if (process.platform !== 'win32') {
      // NTFS has no POSIX mode bits; FL10
      expect(statSync(join(dir, NODE_KEY_FILE)).mode & 0o777).toBe(0o600);
    }
  });

  it('ends with one key when two runs make it at once', async () => {
    const dir = join(tmp(), 'race');
    const keys = await Promise.all([loadIdentity(dir), loadIdentity(dir), loadIdentity(dir)]);
    expect(new Set(keys.map((k) => k.id)).size).toBe(1);
    expect(readdirSync(dir)).toEqual([NODE_KEY_FILE]);
  });

  it('refuses a corrupt key file by name, and leaves it byte for byte', async () => {
    const dir = tmp();
    const path = join(dir, NODE_KEY_FILE);
    writeFileSync(path, 'corrupt\u0000bytes', { mode: 0o600 });
    await expect(loadIdentity(dir)).rejects.toThrow(IdentityFault);
    await expect(loadIdentity(dir)).rejects.toThrow(/node\.key in .* is not a valid key; FlowBench will not replace it because that would change this machine's identity/);
    expect(readFileSync(path, 'utf8')).toBe('corrupt\u0000bytes');
  });

  it('fails loudly when its folder cannot be made', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'file'), '');
    await expect(loadIdentity(join(dir, 'file'))).rejects.toThrow();
  });
});

describe('the pinned Fleet', () => {
  it('is written 0600 and read back; a node not enrolled has none', async () => {
    const dir = tmp();
    expect(await readPin(dir)).toBeUndefined();
    const me = await loadIdentity(dir);
    await savePin(dir, pinOf(me.id));
    expect(await readPin(dir)).toEqual(pinOf(me.id));
    if (process.platform !== 'win32') {
      // NTFS has no POSIX mode bits; FL10
      expect(statSync(join(dir, PIN_FILE)).mode & 0o777).toBe(0o600);
    }
    // the key and the pin, and nothing that could be a token
    expect(readdirSync(dir).sort()).toEqual([PIN_FILE, NODE_KEY_FILE].sort());
    expect(Object.keys(JSON.parse(readFileSync(join(dir, PIN_FILE), 'utf8')) as object).sort()).toEqual(['fingerprint', 'fleetPublicKey', 'machine', 'url']);
  });

  it('refuses to keep or read a pin whose key does not match its fingerprint', async () => {
    const dir = tmp();
    const bad = { ...pinOf('a'.repeat(64)), fingerprint: 'b'.repeat(64) };
    await expect(savePin(dir, bad)).rejects.toThrow(/does not match its pinned fingerprint/);
    writeFileSync(join(dir, PIN_FILE), JSON.stringify(bad));
    await expect(readPin(dir)).rejects.toThrow(/fleet\.json in .* cannot be read .*Enrol this machine again/);
    writeFileSync(join(dir, PIN_FILE), JSON.stringify({ ...pinOf('a'.repeat(64)), fleetPublicKey: 'not a key' }));
    await expect(readPin(dir)).rejects.toThrow(IdentityFault);
    writeFileSync(join(dir, PIN_FILE), '{');
    await expect(readPin(dir)).rejects.toThrow(/is not JSON/);
  });

  it('fails loudly when the pin cannot be read for another reason', async () => {
    const dir = tmp();
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, PIN_FILE));
    await expect(readPin(dir)).rejects.toThrow();
  });
});
