/** `flowbench-node` as a real process: usage and exit 2, and an enrolment against a real Fleet. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PIN_FILE } from '../src/identity.js';
import { aFleet, codeFrom, tmp } from './support.js';

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', BIN, ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: tmp(), USERPROFILE: tmp(), ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (b: Buffer) => (out += b.toString()));
  child.stderr.on('data', (b: Buffer) => (err += b.toString()));
  return new Promise((resolve) => child.on('close', (code) => { resolve({ code, out, err }); }));
}

describe('flowbench-node', () => {
  it('prints usage and exits 2 with no command', async () => {
    const r = await run([]);
    expect(r.code).toBe(2);
    expect(r.err).toBe('Usage: flowbench-node enrol <fleet-url> <code> [--data-dir <dir>]\n       flowbench-node run [--data-dir <dir>] [--slots <n>]\n');
  });

  it('enrols with a real Fleet and exits 0, never printing the code', async () => {
    const fleet = await aFleet();
    try {
      const dir = tmp();
      const code = await codeFrom(fleet);
      const r = await run(['enrol', fleet.url, code], { FLOWBENCH_NODE_DATA: dir });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^Enrolled as machine [0-9a-f]{64}\./);
      expect(r.out + r.err).not.toContain(code.slice(0, code.lastIndexOf('.')));
      expect(existsSync(join(dir, PIN_FILE))).toBe(true);
    } finally {
      await fleet.close();
    }
  });
});
