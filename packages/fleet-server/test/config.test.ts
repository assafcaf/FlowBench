import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, fleetConfig } from '../src/config.js';

const base = { FLOWBENCH_FLEET_DATA_DIR: '/data/fleet', FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE: '/run/secrets/gateway', FLOWBENCH_FLEET_ENGINE_TOKEN_FILE: '/run/secrets/engine' };

describe("Fleet's configuration", () => {
  it('listens on loopback port 7433 unless told otherwise (FL1)', () => {
    const r = fleetConfig(base, 42);
    if (!r.ok) throw new Error(r.error.message);
    expect(DEFAULT_PORT).toBe(7433);
    expect(r.value).toMatchObject({ host: DEFAULT_HOST, port: 7433, dataDir: '/data/fleet', gatewayTokenFile: '/run/secrets/gateway', engineTokenFile: '/run/secrets/engine', shutdownMs: 10_000 });
    expect(r.value.instance).toMatch(/:42$/);
  });

  it('takes a host, port, shutdown time and instance', () => {
    const r = fleetConfig({ ...base, FLOWBENCH_FLEET_HOST: '0.0.0.0', FLOWBENCH_FLEET_PORT: '9000', FLOWBENCH_FLEET_SHUTDOWN_MS: '500', FLOWBENCH_FLEET_INSTANCE: 'fleet-1' }, 1);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({ host: '0.0.0.0', port: 9000, shutdownMs: 500, instance: 'fleet-1' });
  });

  it('names a missing or relative path by its variable, never by its value', () => {
    const r = fleetConfig({ FLOWBENCH_FLEET_DATA_DIR: 'relative/secret-place', FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE: '/run/g' }, 1);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toContain('FLOWBENCH_FLEET_DATA_DIR');
    expect(r.error.message).toContain('FLOWBENCH_FLEET_ENGINE_TOKEN_FILE');
    expect(r.error.message).not.toContain('secret-place');
  });
});
