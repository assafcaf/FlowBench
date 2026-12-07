import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HEALTH_PATHS, NODE_MINIMUM, Probe, Readiness, buildFields, buildText, checkRuntime, readConfig, readiness, runsCode } from '../src/index.js';

describe('the runtime check', () => {
  it('accepts the minimum and every later release', () => {
    expect(checkRuntime(NODE_MINIMUM)).toEqual({ ok: true, value: NODE_MINIMUM });
    expect(checkRuntime('24.11.1', '24.11.0').ok).toBe(true);
    expect(checkRuntime('24.12.0', '24.11.9').ok).toBe(true);
    expect(checkRuntime('26.0.0', '24.11.0').ok).toBe(true);
  });

  it('refuses an older release, naming both versions', () => {
    for (const actual of ['24.10.9', '24.11.0', '23.99.99', '22.23.5']) {
      const r = checkRuntime(actual, '24.11.1');
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe('incompatible');
        expect(r.error.message).toContain(actual);
        expect(r.error.message).toContain('24.11.1');
      }
    }
  });

  it('refuses what is not a plain release', () => {
    for (const actual of ['v24.11.0', '26.0.0-nightly20261201', '24.11', '024.11.0', '']) {
      const r = checkRuntime(actual, '24.11.0');
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('incompatible');
    }
  });

  it('refuses a minimum that is not a release', () => {
    const r = checkRuntime('24.11.0', '24');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid');
  });
});

describe('configuration from the environment', () => {
  const schema = z.object({
    FB_TEST_PORT: z.coerce.number().int().min(1).max(65_535),
    FB_TEST_DATA_DIR: z.string().min(1),
    FB_TEST_TOKEN: z.string().regex(/^tok-[a-z]+$/),
    FB_TEST_MODE: z.enum(['local', 'server']).default('local'),
  });

  it('reads only what the schema names, and fills defaults', () => {
    const r = readConfig(schema, { FB_TEST_PORT: '8080', FB_TEST_DATA_DIR: '/data', FB_TEST_TOKEN: 'tok-abc', PATH: '/bin', HOME: '/root' }, 'FB_TEST_');
    expect(r).toEqual({ ok: true, value: { FB_TEST_PORT: 8080, FB_TEST_DATA_DIR: '/data', FB_TEST_TOKEN: 'tok-abc', FB_TEST_MODE: 'local' } });
  });

  it('reports every problem at once, by name', () => {
    const r = readConfig(schema, { FB_TEST_PORT: '0' }, 'FB_TEST_');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('invalid');
      const names = z.array(z.object({ name: z.string() })).parse(r.error.details?.['problems']).map((p) => p.name).sort();
      expect(names).toEqual(['FB_TEST_DATA_DIR', 'FB_TEST_PORT', 'FB_TEST_TOKEN']);
    }
  });

  it('refuses a misspelt variable under the prefix', () => {
    const r = readConfig(schema, { FB_TEST_PORT: '1', FB_TEST_DATA_DIR: '/d', FB_TEST_TOKEN: 'tok-a', FB_TEST_DATADIR: '/x' }, 'FB_TEST_');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('FB_TEST_DATADIR');
  });

  it('never puts a value in the answer, so a secret cannot reach a log', () => {
    const secret = 'S3cr3t-value-that-must-not-leak';
    const r = readConfig(schema, { FB_TEST_PORT: secret, FB_TEST_DATA_DIR: '', FB_TEST_TOKEN: secret, FB_TEST_MODE: secret, FB_TEST_TYPO: secret }, 'FB_TEST_');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(secret);
  });

  it('refuses a schema variable outside the prefix, and an empty prefix', () => {
    const outside = readConfig(z.object({ OTHER_PORT: z.string() }), { OTHER_PORT: '1' }, 'FB_TEST_');
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.error.message).toContain('OTHER_PORT');
    const empty = readConfig(schema, {}, '');
    expect(empty.ok).toBe(false);
  });

  it('names an object-level problem as the configuration', () => {
    const whole = z.object({ FB_TEST_A: z.string().optional() }).refine((c) => c.FB_TEST_A !== undefined, { error: 'set FB_TEST_A' });
    const r = readConfig(whole, {}, 'FB_TEST_');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('the configuration: set FB_TEST_A');
  });
});

describe('health probes', () => {
  it('uses the Kubernetes paths', () => {
    expect(HEALTH_PATHS).toEqual({ live: '/livez', ready: '/readyz' });
  });

  it('is ready only when every check passes', () => {
    const up = readiness('engine', '0.1.0', [{ name: 'store', ok: true }], ['engine-api/1.6', 'engine/1.0']);
    expect(up.ok && up.value.ready).toBe(true);
    expect(up.ok && up.value.contracts).toEqual(['engine-api/1.6', 'engine/1.0']);
    const down = readiness('engine', '0.1.0', [
      { name: 'store', ok: true },
      { name: 'workers', ok: false, reason: 'no agent runner answers' },
    ], ['engine-api/1.6']);
    expect(down.ok && down.value.ready).toBe(false);
    if (down.ok) expect(Readiness.parse(down.value)).toEqual(down.value);
  });

  it('refuses two checks with one name', () => {
    const r = readiness('engine', '0.1.0', [
      { name: 'store', ok: true },
      { name: 'store', ok: true },
    ], ['engine-api/1.6']);
    expect(r.ok).toBe(false);
  });

  it('names the contracts the service speaks (ADR-0055): at least one, each a version', () => {
    expect(readiness('engine', '0.1.0', [], []).ok).toBe(false);
    const bad = readiness('engine', '0.1.0', [], ['engine api 1']);
    expect(bad.ok ? '' : bad.error.message).toMatch(/it named engine api 1/);
    // a service from before ADR-0055 names none, and is still read
    expect(Readiness.safeParse({ service: 'engine', version: '0.1.0', ready: true, checks: [] }).success).toBe(true);
  });

  it('requires a reason for a failing check', () => {
    expect(Probe.safeParse({ name: 'store', ok: false }).success).toBe(false);
    expect(Probe.safeParse({ name: 'store', ok: false, reason: 'locked' }).success).toBe(true);
  });
});

describe('the commits a service runs (ADR-0055 item 5)', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  it('names the image as build and image, and the code apart from it', () => {
    expect(buildFields({})).toEqual({});
    expect(buildFields({ image: A })).toEqual({ build: A, image: A });
    expect(buildFields({ image: A, code: B })).toEqual({ build: A, image: A, code: B });
    expect(buildFields({ code: B })).toEqual({ code: B });
  });

  it('compares services by the code they run, falling back to the image and the older build', () => {
    expect(runsCode({ image: A, code: B })).toBe(B);
    expect(runsCode({ image: A })).toBe(A);
    expect(runsCode({ build: A })).toBe(A);
    expect(runsCode({})).toBeUndefined();
  });

  it('says "dev sync" only when the code moved ahead of its image', () => {
    expect(buildText({})).toBeUndefined();
    expect(buildText({ image: A })).toBe('code aaaaaaa');
    expect(buildText({ build: A })).toBe('code aaaaaaa');
    expect(buildText({ code: B })).toBe('code bbbbbbb');
    expect(buildText({ image: A, code: B })).toBe('code bbbbbbb (image aaaaaaa, dev sync)');
    expect(buildText({ image: 'local', code: 'local' })).toBe('code local');
  });

  it('puts the commits on the readiness answer', () => {
    const r = readiness('engine', '1.0.0', [], ['engine/1.0'], { image: A, code: B });
    expect(r.ok && Readiness.parse(r.value)).toMatchObject({ build: A, image: A, code: B });
  });
});
