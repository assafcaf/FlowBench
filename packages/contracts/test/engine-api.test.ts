import { describe, expect, it } from 'vitest';
import { CommandRequest, ENGINE_API_CONTRACT, ENGINE_API_LIMITS, ENGINE_API_SERVICE, ERROR_CODES, EngineCommands, EventPageQuery, HTTP_STATUS, RunId, RunPageQuery, StreamFrom, isEngineCommand, parseVersion } from '../src/index.js';

const req = { id: 'c1', type: 'stop', v: 1, at: '2026-12-02T10:00:00.000Z', by: { client: 'gateway', person: 'p1' }, idempotencyKey: 'k1', runId: 'r1', body: {} };

describe('engine-api/1', () => {
  it('names itself as a service contract', () => {
    expect(parseVersion(ENGINE_API_CONTRACT)).toEqual({ service: ENGINE_API_SERVICE, major: 1, minor: 0 });
  });

  it('knows exactly the engine commands, and no inherited name', () => {
    for (const t of Object.keys(EngineCommands)) expect(isEngineCommand(t)).toBe(true);
    expect(isEngineCommand('toString')).toBe(false);
    expect(isEngineCommand('launch')).toBe(false);
  });

  it('takes a command request with its idempotency key, and refuses one without', () => {
    expect(CommandRequest.safeParse(req).success).toBe(true);
    const { idempotencyKey: _k, ...nokey } = req;
    expect(CommandRequest.safeParse(nokey).success).toBe(false);
    expect(CommandRequest.safeParse({ ...req, type: 'launch' }).success).toBe(false);
    expect(CommandRequest.safeParse({ ...req, v: 2 }).success).toBe(false);
    expect(CommandRequest.safeParse({ ...req, at: 'today' }).success).toBe(false);
    expect(CommandRequest.safeParse({ ...req, extra: 1 }).success).toBe(false);
    expect(CommandRequest.safeParse({ ...req, runId: '../r' }).success).toBe(false);
  });

  it('bounds run ids, pages and stream positions', () => {
    expect(RunId.safeParse('a'.repeat(ENGINE_API_LIMITS.idChars)).success).toBe(true);
    expect(RunId.safeParse('a'.repeat(ENGINE_API_LIMITS.idChars + 1)).success).toBe(false);
    expect(RunPageQuery.parse({})).toEqual({ limit: ENGINE_API_LIMITS.defaultPage });
    expect(RunPageQuery.parse({ limit: '5', after: 'r1' })).toEqual({ limit: 5, after: 'r1' });
    expect(RunPageQuery.safeParse({ limit: String(ENGINE_API_LIMITS.page + 1) }).success).toBe(false);
    expect(EventPageQuery.parse({})).toEqual({ after: 0, limit: ENGINE_API_LIMITS.defaultPage });
    expect(EventPageQuery.safeParse({ after: '-1' }).success).toBe(false);
    expect(StreamFrom.parse('12')).toBe(12);
    expect(StreamFrom.safeParse('1.5').success).toBe(false);
  });

  it('gives every error code one HTTP status, and only unavailable is worth a retry', () => {
    expect(Object.keys(HTTP_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    expect(HTTP_STATUS.unavailable).toBe(503);
  });
});
