import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, DEFAULT_SESSION_MS, DEFAULT_SHUTDOWN_MS, gatewayConfig } from '../src/index.js';
import { tmp } from './support.js';

describe('the Gateway\'s configuration (GW1)', () => {
  it('fills every default, and keeps the engine URL without a trailing slash', () => {
    const root = tmp();
    expect(gatewayConfig({ FLOWBENCH_GATEWAY_DATA_DIR: root, FLOWBENCH_GATEWAY_ENGINE_URL: 'http://127.0.0.1:7431/', FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: join(root, 't') })).toEqual({
      ok: true,
      value: { dataDir: root, host: DEFAULT_HOST, port: DEFAULT_PORT, engineUrl: 'http://127.0.0.1:7431', engineTokenFile: join(root, 't'), sessionMs: DEFAULT_SESSION_MS, shutdownMs: DEFAULT_SHUTDOWN_MS },
    });
  });

  it('refuses what is missing, misspelt, out of range, not absolute or not a plain engine URL, by name and never by value', () => {
    const r = gatewayConfig({ FLOWBENCH_GATEWAY_DATA_DIR: 'relative', FLOWBENCH_GATEWAY_ENGINE_URL: 'http://user:hunter2@engine:1/path', FLOWBENCH_GATEWAY_SESSION_MS: '5', FLOWBENCH_GATEWAY_PORTT: '1' });
    expect(r.ok).toBe(false);
    const text = JSON.stringify(r);
    for (const name of ['FLOWBENCH_GATEWAY_DATA_DIR', 'FLOWBENCH_GATEWAY_ENGINE_URL', 'FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE', 'FLOWBENCH_GATEWAY_SESSION_MS', 'FLOWBENCH_GATEWAY_PORTT']) expect(text).toContain(name);
    expect(text).not.toContain('hunter2');
    expect(gatewayConfig({ FLOWBENCH_GATEWAY_DATA_DIR: '/d', FLOWBENCH_GATEWAY_ENGINE_URL: 'ftp://engine', FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: '/t' }).ok).toBe(false);
  });
});
