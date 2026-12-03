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

describe('the Gateway\'s Assistant settings', () => {
  const base = { FLOWBENCH_GATEWAY_DATA_DIR: '/d', FLOWBENCH_GATEWAY_ENGINE_URL: 'http://127.0.0.1:7431', FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: '/t' };

  it('takes the Assistant\'s URL and token file together', () => {
    const r = gatewayConfig({ ...base, FLOWBENCH_GATEWAY_ASSISTANT_URL: 'http://127.0.0.1:7432/', FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: '/a' });
    expect(r.ok && r.value.assistant).toEqual({ url: 'http://127.0.0.1:7432', tokenFile: '/a' });
    const none = gatewayConfig(base);
    expect(none.ok && none.value.assistant).toBeUndefined();
  });

  it('GW14: takes the launcher\'s URL (with its path, no trailing slash) and key file together, never one alone', () => {
    const r = gatewayConfig({ ...base, FLOWBENCH_GATEWAY_LAUNCHER_URL: 'http://web:5173/__flowbench/claude/', FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE: '/k' });
    expect(r.ok && r.value.launcher).toEqual({ url: 'http://web:5173/__flowbench/claude', keyFile: '/k' });
    expect(JSON.stringify(gatewayConfig({ ...base, FLOWBENCH_GATEWAY_LAUNCHER_URL: 'http://web:5173/x' }))).toContain('FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE');
    expect(JSON.stringify(gatewayConfig({ ...base, FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE: '/k' }))).toContain('FLOWBENCH_GATEWAY_LAUNCHER_URL');
    const bad = gatewayConfig({ ...base, FLOWBENCH_GATEWAY_LAUNCHER_URL: 'http://u:hunter2@web:1/x?q=1', FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE: '/k' });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain('hunter2');
  });

  it('refuses one without the other, and a URL with a path or credentials, never echoing it', () => {
    expect(JSON.stringify(gatewayConfig({ ...base, FLOWBENCH_GATEWAY_ASSISTANT_URL: 'http://127.0.0.1:7432' }))).toContain('FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE');
    expect(JSON.stringify(gatewayConfig({ ...base, FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: '/a' }))).toContain('FLOWBENCH_GATEWAY_ASSISTANT_URL');
    const bad = gatewayConfig({ ...base, FLOWBENCH_GATEWAY_ASSISTANT_URL: 'http://u:hunter2@a:1/x', FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: '/a' });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain('hunter2');
  });
});
