import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLEET_API_CONTRACT, FLEET_API_SERVICE, FleetPlacementAnswer, FleetUsageReport, FleetLimitReport, FleetSlotRequest, FleetEnrolCodeRequest, FleetEnrolCode, FleetEnrolRequest, FleetEnrolAnswer, partName, readAnswer, readCommand, parseVersion } from '../src/index.js';

describe('fleet-api/1', () => {
  it('names itself as a service contract', () => {
    expect(parseVersion(FLEET_API_CONTRACT)).toMatchObject({ service: FLEET_API_SERVICE, major: 1 });
    expect(FLEET_API_SERVICE).toBe('fleet-api');
  });

  const placed = { kind: 'placed', machine: 'm1', login: 'sub1' };
  const wait = { kind: 'wait', reason: 'waiting for a slot on X (2/2 busy)' };
  const refusal = { kind: 'refusal', reason: 'X has no secret NAME' };

  it('answers a placement with a machine and login, a wait, or a refusal, each with a reason in words', () => {
    for (const a of [placed, wait, refusal]) expect(FleetPlacementAnswer.safeParse(a).success).toBe(true);
    expect(FleetPlacementAnswer.safeParse({ kind: 'wait' }).success).toBe(false);
    expect(FleetPlacementAnswer.safeParse({ kind: 'refusal', reason: '' }).success).toBe(false);
    expect(FleetPlacementAnswer.safeParse({ kind: 'maybe' }).success).toBe(false);
  });

  it('reads an answer tolerantly and a command strictly (ADR-0055)', () => {
    expect(readAnswer(FleetPlacementAnswer, { ...placed, addedLater: 1 }).ok).toBe(true);
    expect(readCommand(FleetSlotRequest, { machine: 'm1', callId: 'c1', extra: 1 }).ok).toBe(false);
    expect(readCommand(FleetSlotRequest, { machine: 'm1', callId: 'c1' }).ok).toBe(true);
  });

  it('takes a usage report idempotent by effect id, and a limit report with an optional reset', () => {
    expect(FleetUsageReport.safeParse({ effectId: 'e1', subscription: 'sub1', harness: 'claude', tokens: 10 }).success).toBe(true);
    expect(FleetUsageReport.safeParse({ subscription: 'sub1', harness: 'claude', tokens: 10 }).success).toBe(false);
    expect(FleetLimitReport.safeParse({ subscription: 'sub1', harness: 'claude' }).success).toBe(true);
    expect(FleetLimitReport.safeParse({ subscription: 'sub1', harness: 'claude', resetsAt: '2026-12-06T15:00:00.000Z' }).success).toBe(true);
    expect(FleetLimitReport.safeParse({ subscription: 'sub1', harness: 'claude', resetsAt: 'later' }).success).toBe(false);
  });

  const fingerprint = 'a'.repeat(64);
  const nonce = 'n'.repeat(43);

  it('asks for an enrolment code by machine name, and answers it with the fingerprint, expiry and command', () => {
    expect(readCommand(FleetEnrolCodeRequest, { name: 'build-01' }).ok).toBe(true);
    expect(readCommand(FleetEnrolCodeRequest, { name: '  ' }).ok).toBe(false);
    expect(readCommand(FleetEnrolCodeRequest, { name: 'x', extra: 1 }).ok).toBe(false);
    const code = { code: `secret.${fingerprint}`, fingerprint, expiresAt: '2026-12-06T12:15:00.000Z', command: `flowbench-node enrol http://fleet secret.${fingerprint}` };
    expect(readAnswer(FleetEnrolCode, { ...code, later: true }).ok).toBe(true);
    expect(readAnswer(FleetEnrolCode, { ...code, fingerprint: 'nothex' }).ok).toBe(false);
  });

  it('redeems a code with a public key and a required nonce, and answers with the id, the key and a signature', () => {
    const req = { code: `secret.${fingerprint}`, publicKey: '-----BEGIN PUBLIC KEY-----', nonce };
    expect(readCommand(FleetEnrolRequest, req).ok).toBe(true);
    expect(readCommand(FleetEnrolRequest, { ...req, nonce: undefined }).ok).toBe(false);
    expect(readCommand(FleetEnrolRequest, { ...req, nonce: 'short' }).ok).toBe(false);
    expect(readCommand(FleetEnrolRequest, { ...req, extra: 1 }).ok).toBe(false);
    const answer = { machine: fingerprint, fleetPublicKey: '-----BEGIN PUBLIC KEY-----', fleetSignature: 'BBBB' };
    expect(readCommand(FleetEnrolAnswer, answer).ok).toBe(true);
    expect(readCommand(FleetEnrolAnswer, { ...answer, fleetSignature: undefined }).ok).toBe(false);
    expect(readCommand(FleetEnrolAnswer, { ...answer, extra: 1 }).ok).toBe(false);
  });

  it('names the node agent in plain words', () => {
    expect(partName('node')).toBe('the node agent');
  });

  // Fleet's enrol.ts and the node's cli.ts are not request doors that check:standard scans
  // (REQUEST_DOORS), so the marks of the shapes they read strictly are proven here (ADR-0058).
  it('marks every enrol shape read strictly as a command, in the schema and in shapes.json; the code answer stays an answer', () => {
    const shapes = JSON.parse(readFileSync(new URL('../shapes.json', import.meta.url), 'utf8')) as Record<string, { schemas: Record<string, { direction?: string }> }>;
    const kept = shapes['fleet-api.ts']?.schemas ?? {};
    for (const [name, schema] of Object.entries({ FleetEnrolCodeRequest, FleetEnrolRequest, FleetEnrolAnswer })) {
      expect(schema.meta()?.['direction'], name).toBe('command');
      expect(kept[name]?.direction, name).toBe('command');
    }
    expect(FleetEnrolCode.meta()?.['direction']).toBeUndefined();
    expect(kept['FleetEnrolCode']).toBeDefined();
    expect(kept['FleetEnrolCode']?.direction).toBeUndefined();
  });
});
