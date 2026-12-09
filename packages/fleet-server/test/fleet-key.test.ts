/** Fleet's own key (ADR-0058): made once at first start, 0600, kept; a broken one is never replaced. */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyFromPem } from '@flowbench/fleet';
import { describe, expect, it } from 'vitest';
import { FLEET_KEY_FILE, FleetKeyFault, loadFleetKey } from '../src/fleet-key.js';
import { tmp } from './support.js';

describe("Fleet's key", () => {
  it('is made once, then read again with the same fingerprint', async () => {
    const dir = tmp();
    const a = await loadFleetKey(dir);
    const b = await loadFleetKey(dir);
    expect(b.id).toBe(a.id);
    expect(keyFromPem(readFileSync(join(dir, FLEET_KEY_FILE), 'utf8')).id).toBe(a.id);
    expect(readdirSync(dir)).toEqual([FLEET_KEY_FILE]);
    if (process.platform !== 'win32') {
      // NTFS has no POSIX mode bits; FL10
      expect(statSync(join(dir, FLEET_KEY_FILE)).mode & 0o777).toBe(0o600);
    }
  });

  it('ends with one key when two starts race', async () => {
    const dir = join(tmp(), 'new');
    const keys = await Promise.all([loadFleetKey(dir), loadFleetKey(dir), loadFleetKey(dir)]);
    expect(new Set(keys.map((k) => k.id)).size).toBe(1);
    expect(readdirSync(dir)).toEqual([FLEET_KEY_FILE]);
  });

  it('refuses a key file that does not parse, by name, and leaves it as it was', async () => {
    const dir = tmp();
    const path = join(dir, FLEET_KEY_FILE);
    writeFileSync(path, 'not a key', { mode: 0o600 });
    await expect(loadFleetKey(dir)).rejects.toThrow(FleetKeyFault);
    await expect(loadFleetKey(dir)).rejects.toThrow(/fleet\.key in .* is not a valid key .*Fleet will not replace it/);
    expect(readFileSync(path, 'utf8')).toBe('not a key');
  });

  it('fails loudly when its folder cannot be written', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'file'), '');
    await expect(loadFleetKey(join(dir, 'file'))).rejects.toThrow();
  });
});
