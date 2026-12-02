import { describe, expect, it } from 'vitest';
import { ClientKey, GATEWAY_CONTRACT, GATEWAY_LIMITS, Person, RunCommand, ServiceErrorSchema, StartRequest, isRunCommand, parseVersion } from '../src/index.js';

const place = { repo: 'demo', base: 'a'.repeat(40), branch: 'b' };

describe('gateway/1.0', () => {
  it('names itself as a service contract', () => {
    expect(parseVersion(GATEWAY_CONTRACT)).toEqual({ service: 'gateway', major: 1, minor: 0 });
  });

  it('a start names a version, never a plan, hash or harness', () => {
    expect(StartRequest.parse({ project: 'p1', version: 1, place })).toEqual({ project: 'p1', version: 1, place, bindings: [], inputs: {}, params: {}, secrets: {} });
    expect(StartRequest.safeParse({ project: 'p1', version: 1, place, plan: {} }).success).toBe(false);
    expect(StartRequest.safeParse({ project: 'p1', version: 0, place }).success).toBe(false);
  });

  it('every engine command but start is a run command', () => {
    expect(isRunCommand('stop')).toBe(true);
    expect(isRunCommand('abandon')).toBe(true);
    expect(isRunCommand('start')).toBe(false);
    expect(RunCommand.safeParse({ type: 'start', body: {} }).success).toBe(false);
  });

  it('a person and a key fit the engine\'s key together', () => {
    expect(Person.safeParse('assaf').success).toBe(true);
    expect(Person.safeParse('Assaf').success).toBe(false);
    expect(Person.safeParse('a'.repeat(65)).success).toBe(false);
    expect(ClientKey.safeParse('k'.repeat(GATEWAY_LIMITS.keyChars)).success).toBe(true);
    expect(ClientKey.safeParse('has space').success).toBe(false);
    expect(64 + 1 + GATEWAY_LIMITS.keyChars).toBeLessThanOrEqual(200);
  });

  it('proves an error as it travels', () => {
    expect(ServiceErrorSchema.safeParse({ code: 'conflict', message: 'm', retryable: false }).success).toBe(true);
    expect(ServiceErrorSchema.safeParse({ code: 'oops', message: 'm', retryable: false }).success).toBe(false);
  });
});
