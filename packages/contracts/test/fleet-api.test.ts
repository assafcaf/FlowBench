import { describe, expect, it } from 'vitest';
import { FLEET_API_CONTRACT, FLEET_API_SERVICE, FleetPlacementAnswer, FleetUsageReport, FleetLimitReport, FleetSlotRequest, readAnswer, readCommand, parseVersion } from '../src/index.js';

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
});
