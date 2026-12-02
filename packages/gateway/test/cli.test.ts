import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GatewayStore } from '../src/index.js';
import { tmp } from './support.js';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const run = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], { env: { PATH: process.env['PATH'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, encoding: 'utf8' });

describe('the token command line', () => {
  it('creates a token in the Gateway\'s database and prints it once; refuses a wrong command (64) or no data folder (78)', () => {
    const dir = tmp();
    const made = run(['token', 'create', 'assaf'], { FLOWBENCH_GATEWAY_DATA_DIR: dir });
    expect(made.status).toBe(0);
    const token = made.stdout.split('\n')[0] ?? '';
    expect(token).toMatch(/^fbt_[A-Za-z0-9_-]{43}$/);
    const store = new GatewayStore(join(dir, 'gateway.db'));
    expect(store.tokenOwner(token)).toBe('assaf');
    store.close();
    const wrong = run(['token', 'make', 'assaf'], { FLOWBENCH_GATEWAY_DATA_DIR: dir });
    expect(wrong.status).toBe(64);
    expect(wrong.stderr).toContain('Usage: flowbench-gateway token create');
    const none = run(['token', 'create', 'assaf'], {});
    expect(none.status).toBe(78);
    expect(none.stderr).toContain('FLOWBENCH_GATEWAY_DATA_DIR');
  });
});
