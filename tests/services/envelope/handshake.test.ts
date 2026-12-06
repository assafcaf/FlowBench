/**
 * The envelope every service speaks (services doc, "The handshake"): hello/welcome/incompatible,
 * one error shape, request bodies checked at the boundary. Against @flowbench/contracts.
 */
import { describe, expect, it } from 'vitest';
import { contracts, missing, needed, type ContractsModule } from '../sut.js';

describe.skipIf(!contracts)(`the handshake${contracts ? '' : ` (${missing('@flowbench/contracts')})`}`, () => {
  const C = (): ContractsModule => needed(contracts, '@flowbench/contracts');
  const hello = (contract: string, service = 'engine') => ({ service, contract, client: 'web', capabilities: [] });

  it('welcomes the same major at a minor at least the client’s (a newer minor only adds, so it has all the client needs)', () => {
    expect(C().welcome(hello('engine/1'), 'engine/1.3')).toMatchObject({ ok: true, contract: 'engine/1.3' });
    expect(C().welcome(hello('engine/1.3'), 'engine/1.3')).toMatchObject({ ok: true });
  });

  it('refuses a client that needs a newer minor than the service speaks: it may use what the service lacks (F18)', () => {
    const r = C().welcome(hello('engine/1.7'), 'engine/1.0');
    expect(r).toMatchObject({ ok: false, error: { code: 'incompatible', retryable: false }, supported: ['engine/1.0'] });
    // ADR-0055: plain words, naming both sides and which one to restart
    expect(r.error?.message).toBe('The web app needs engine 1.7, the engine speaks 1.0: restart the engine so both run the same FlowBench version.');
  });

  it('refuses another major, naming what it speaks, and how to fix it', () => {
    const r = C().welcome(hello('engine/2'), 'engine/1.3');
    expect(r.ok).toBe(false);
    expect(r.error).toMatchObject({ code: 'incompatible', retryable: false });
    expect(r.supported).toEqual(['engine/1.3']);
    expect(r.error?.message).toBe('The web app speaks engine 2, the engine speaks 1: restart the engine so both run the same FlowBench version.');
  });

  it('refuses a hello meant for another service, and a version it cannot read', () => {
    expect(C().welcome(hello('registry/1', 'registry'), 'engine/1.0').ok).toBe(false);
    expect(C().welcome(hello('engine/1', 'registry'), 'engine/1.0').ok).toBe(false);
    expect(C().welcome(hello('engine-one'), 'engine/1.0').ok).toBe(false);
  });

  it('reads versions the way the contract writes them', () => {
    expect(C().parseVersion('engine/1.3')).toEqual({ service: 'engine', major: 1, minor: 3 });
    expect(C().parseVersion('engine/2')).toEqual({ service: 'engine', major: 2, minor: 0 });
    for (const bad of ['engine', '/1', 'Engine/1', 'engine/1.x', 'engine/1.2.3']) expect(C().parseVersion(bad), bad).toBeUndefined();
    expect(C().Hello.safeParse(hello('engine/1')).success).toBe(true);
    expect(C().Hello.safeParse({ ...hello('engine/1'), contract: 'one' }).success).toBe(false);
  });

  it('the engine speaks engine/1', () => {
    expect(C().parseVersion(C().ENGINE_CONTRACT)).toMatchObject({ service: 'engine', major: 1 });
  });

  it('has one closed set of error codes, and only unavailable is worth retrying (a conflict is about the state: asking again changes nothing, F19)', () => {
    expect([...C().ERROR_CODES].sort()).toEqual(['conflict', 'incompatible', 'invalid', 'not_found', 'refused', 'unavailable']);
    for (const code of C().ERROR_CODES) expect(new (C().ContractError)(code, 'Plain words.').toJSON().retryable, code).toBe(code === 'unavailable');
    expect(JSON.parse(JSON.stringify(new (C().ContractError)('refused', 'Not here.', { rule: 'x' })))).toEqual({ code: 'refused', message: 'Not here.', retryable: false, details: { rule: 'x' } });
  });

  it('checks a command body at the boundary and names the field that is wrong', () => {
    const answer = C().EngineCommands.answer;
    expect(C().check(answer, { item: 'q1', answer: 'approve' })).toMatchObject({ ok: true });
    const r = C().check(answer, { item: 'q1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(r.error?.message).toMatch(/answer/);
    expect(C().check(C().EngineCommands['resumeHalt'], { halt: '', action: 'retry' }).ok).toBe(false);
  });

  it('lists every engine/1 command of the spec', () => {
    for (const c of ['start', 'answer', 'resumeHalt', 'retry', 'stop', 'resume']) expect(Object.keys(C().EngineCommands)).toContain(c);
  });
});
