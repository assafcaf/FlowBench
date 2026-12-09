import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLEET_API_CONTRACT, FLEET_API_SERVICE, FleetPlacementAnswer, FleetUsageReport, FleetLimitReport, FleetSlotRequest, FleetEnrolCodeRequest, FleetEnrolCode, FleetEnrolRequest, FleetEnrolAnswer, FleetMachine, FleetMachineList, FleetMachineSettings, GRACE_SECONDS, partName, readAnswer, readCommand, parseVersion } from '../src/index.js';

describe('fleet-api/1', () => {
  it('names itself as a service contract, at 1.2 since the machine shapes (ADR-0066)', () => {
    expect(FLEET_API_CONTRACT).toBe('fleet-api/1.2');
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

  it('names the node agent, and Fleet as the side that serves the node link, in plain words', () => {
    expect(partName('node')).toBe('the node agent');
    expect(partName('node-link')).toBe('Fleet');
  });

  // Fleet's enrol.ts and the node's cli.ts are not request doors that check:standard scans
  // (REQUEST_DOORS), so the marks of the shapes they read strictly are proven here (ADR-0065).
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

  const machine = {
    id: fingerprint, name: 'build-01', enrolledAt: '2026-12-09T12:00:00.000Z', status: 'online', lastSeen: '2026-12-09T14:01:30.000Z',
    slots: 2, busy: 0, slotsOffered: 3, slotsCap: 2, graceSeconds: 120, cpuFree: 0.5, memoryFreeMb: 1024, diskFreeMb: 2048,
    harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' }],
  };

  it('lists machines with their status, slots and last heartbeat; a newer field is dropped, a bad one refused', () => {
    expect(readAnswer(FleetMachineList, { machines: [machine, { ...machine, status: 'offline', offlineSince: '2026-12-09T14:02:00.000Z', lastSeen: undefined }] }).ok).toBe(true);
    expect(readAnswer(FleetMachine, { ...machine, later: 1 }).ok).toBe(true);
    expect(FleetMachine.safeParse({ ...machine, later: 1 }).success).toBe(false);
    for (const bad of [{ status: 'asleep' }, { slots: -1 }, { slotsCap: 0 }, { graceSeconds: 3601 }, { lastSeen: '14:01' }, { id: 'm1' }]) expect(FleetMachine.safeParse({ ...machine, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it('sets a machine\'s slots (1 or more) and grace (0 to 3600 s, 120 by default), strictly', () => {
    expect(GRACE_SECONDS).toEqual({ min: 0, max: 3600, default: 120 });
    for (const ok of [{ machine: fingerprint }, { machine: fingerprint, slots: 1 }, { machine: fingerprint, graceSeconds: 0 }, { machine: fingerprint, graceSeconds: 3600 }]) expect(readCommand(FleetMachineSettings, ok).ok, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ machine: fingerprint, slots: 0 }, { machine: fingerprint, slots: 1.5 }, { machine: fingerprint, graceSeconds: -1 }, { machine: fingerprint, graceSeconds: 3601 }, { machine: fingerprint, extra: 1 }, { slots: 1 }]) expect(readCommand(FleetMachineSettings, bad).ok, JSON.stringify(bad)).toBe(false);
  });

  it('marks the settings a command and the machine list an answer, in the schema and in shapes.json', () => {
    const shapes = JSON.parse(readFileSync(new URL('../shapes.json', import.meta.url), 'utf8')) as Record<string, { version: string; schemas: Record<string, { direction?: string }> }>;
    const kept = shapes['fleet-api.ts'];
    expect(kept?.version).toBe(FLEET_API_CONTRACT.replace(/\.\d+$/u, '')); // shapes are kept per major (ADR-0055)
    expect(FleetMachineSettings.meta()?.['direction']).toBe('command');
    expect(kept?.schemas['FleetMachineSettings']?.direction).toBe('command');
    for (const name of ['FleetMachine', 'FleetMachineList']) {
      expect(kept?.schemas[name], name).toBeDefined();
      expect(kept?.schemas[name]?.direction, name).toBeUndefined();
    }
  });
});
