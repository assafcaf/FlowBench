import { describe, expect, it } from 'vitest';
import { REASONS, ServiceErrorSchema, asServiceError, refuse, refusedFor, EMPTY_PLAN, ContractError, ENGINE_CONTRACT, EngineCommands, check, compatibility, parseVersion, welcome, type Result } from '../src/index.js';

describe('handshake', () => {
  const hello = (contract: string, service = 'engine') => ({ service, contract, client: 'web', capabilities: [] });

  it('accepts the same major, newer minor on the service side', () => {
    expect(welcome(hello('engine/1.0'), 'engine/1.3', ['stream'])).toEqual({ ok: true, contract: 'engine/1.3', capabilities: ['stream'] });
  });

  it('refuses a client that needs a newer minor than the service speaks (F18)', () => {
    const a = welcome(hello('engine/1.3'), 'engine/1.1');
    expect(a.ok ? '' : a.error.message).toBe('The web app needs engine 1.3, the engine speaks 1.1: restart the engine so both run the same FlowBench version.');
    expect(welcome(hello('engine/1.1'), 'engine/1.1').ok).toBe(true);
  });

  it('refuses another major or another service, naming what it speaks', () => {
    const a = welcome(hello('engine/2.0'), ENGINE_CONTRACT);
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.error.code).toBe('incompatible');
      expect(a.supported).toEqual([ENGINE_CONTRACT]);
    }
    expect(welcome(hello('registry/1.0', 'registry'), ENGINE_CONTRACT).ok).toBe(false);
  });

  it('says a mismatch in plain words, naming both sides and which one to restart (ADR-0055)', () => {
    const msg = (r: Result<string>): string => (r.ok ? r.value : r.error.message);
    expect(msg(compatibility('web', 'engine-api/1.6', 'engine', ['engine-api/2.0']))).toBe('The web app speaks engine-api 1, the engine speaks 2: restart the web app so both run the same FlowBench version.');
    expect(msg(compatibility('gateway', 'engine-api/2.0', 'engine', ['engine-api/1.6']))).toBe('The Gateway speaks engine-api 2, the engine speaks 1: restart the engine so both run the same FlowBench version.');
    expect(msg(compatibility('gateway', 'engine-api/1.6', 'engine', ['engine-api/1.7', 'engine/1.0']))).toBe('engine-api/1.7');
    expect(msg(compatibility('gateway', 'engine-api/1.6', 'engine', ['engine/1.0']))).toBe('The Gateway speaks engine-api/1.6, and the engine does not speak engine-api at all (it speaks engine/1.0). Check that the Gateway is pointed at the engine.');
    expect(msg(compatibility('gateway', 'engine-api/1.6', 'engine', []))).toMatch(/it speaks nothing/);
    expect(msg(compatibility('robot', 'nonsense', 'gateway', ['gateway/1.4']))).toBe('"robot" names its contract "nonsense", which is not <service>/<major>.<minor>; the Gateway speaks gateway/1.4. Restart "robot" so both run the same FlowBench version.');
    const refused = compatibility('web', 'gateway/1.5', 'gateway', ['gateway/1.4']);
    expect(refused.ok ? undefined : refused.error.details).toEqual({ wants: 'gateway/1.5', speaks: ['gateway/1.4'] });
    const other = welcome(hello('engine/1.0', 'registry'), 'engine/1.0');
    expect(other.ok ? '' : other.error.message).toBe('The web app asked for the Registry, and this is the engine. Check where the web app is pointed.');
  });

  it('parses versions', () => {
    expect(parseVersion('engine/1')).toEqual({ service: 'engine', major: 1, minor: 0 });
    expect(parseVersion('Engine/x')).toBeUndefined();
  });
});

describe('errors and checks at the boundary', () => {
  it('names the field that is wrong', () => {
    const r = check(EngineCommands.answer, { item: 'ask1' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: 'invalid', retryable: false });
    if (!r.ok) expect(r.error.message).toMatch(/^answer:/);
  });

  it('fills defaults on a valid start', () => {
    const r = check(EngineCommands.start, { runId: 'r1', plan: EMPTY_PLAN, project: 'p1', versionHash: 'h', harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'r', base: 'a'.repeat(40), branch: 'b' }, workflow: 'main' });
    expect(r.ok && [r.value.inputs, r.value.params, r.value.secrets, r.value.bindings]).toEqual([{}, {}, {}, []]);
  });

  it('carries a thrown error out in the one shape', () => {
    // a conflict meets the same state when sent again: never retryable (F19); only unavailable is
    expect(JSON.parse(JSON.stringify(new ContractError('conflict', 'Answered already.')))).toEqual({ code: 'conflict', message: 'Answered already.', retryable: false });
    expect(new ContractError('unavailable', 'Down.').toJSON().retryable).toBe(true);
    expect(new ContractError('invalid', 'Bad.', { field: 'x' }).toJSON()).toEqual({ code: 'invalid', message: 'Bad.', retryable: false, details: { field: 'x' } });
  });
});

describe('refusal reasons (ADR-0055 item 6)', () => {
  it('carries the reason on a refusal, and reads it from the body', () => {
    const r = refuse(REASONS.token, 'refused', 'Sign in again.', { at: 'gateway' });
    expect(r.error).toEqual({ code: 'refused', message: 'Sign in again.', retryable: false, reason: 'token', details: { at: 'gateway' } });
    expect(ServiceErrorSchema.parse(r.error)).toEqual(r.error);
    expect(refusedFor(r.error, REASONS.token)).toBe(true);
    expect(refusedFor(r.error, REASONS.session)).toBe(false);
    expect(refusedFor(undefined, REASONS.token)).toBe(false);
    expect(refusedFor({}, REASONS.token)).toBe(false);
  });

  it('reads a refusal as one ServiceError shape, leaving out absent fields', () => {
    expect(asServiceError({ code: 'invalid', message: 'Bad.', retryable: false })).toEqual({ code: 'invalid', message: 'Bad.', retryable: false });
    expect(asServiceError({ code: 'invalid', message: 'Bad.', retryable: false, reason: 'deployment', details: { a: 1 } })).toEqual({ code: 'invalid', message: 'Bad.', retryable: false, reason: 'deployment', details: { a: 1 } });
    expect(ServiceErrorSchema.safeParse({ code: 'invalid', message: 'Bad.', retryable: false, reason: '' }).success).toBe(false);
  });
});
