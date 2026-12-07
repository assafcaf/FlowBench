import { describe, expect, it } from 'vitest';
import { CommandRequest, ENGINE_API_CONTRACT, ENGINE_API_LIMITS, ENGINE_API_SERVICE, ERROR_CODES, EngineCommands, EventPageQuery, HTTP_STATUS, RunId, RunDeleteQuery, RunDeleted, RunFilesQuery, RunPageQuery, StreamFrom, isEngineCommand, parseVersion } from '../src/index.js';

const req = { id: 'c1', type: 'stop', v: 1, at: '2026-12-02T10:00:00.000Z', by: { client: 'gateway', person: 'p1' }, idempotencyKey: 'k1', runId: 'r1', body: {} };

describe('engine-api/1', () => {
  it('names itself as a service contract', () => {
    // the minor is worked out from the change files (ADR-0055 item 7), never typed here
    expect(parseVersion(ENGINE_API_CONTRACT)).toMatchObject({ service: ENGINE_API_SERVICE, major: 1 });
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

  it('takes a run file path only inside the run, and a delete only with branches true or false (1.1)', () => {
    for (const bad of ['../x', '/etc/passwd', 'a//b', './a', 'a/./b', 'a/..', 'a\\b', 'C:x', 'a\0b', 'x'.repeat(ENGINE_API_LIMITS.pathChars + 1)]) expect(RunFilesQuery.safeParse({ path: bad }).success, bad).toBe(false);
    expect(RunFilesQuery.parse({})).toEqual({ path: '' });
    expect(RunFilesQuery.parse({ path: 'copies/1/note.md', after: 'a' })).toEqual({ path: 'copies/1/note.md', after: 'a' });
    expect(RunDeleteQuery.parse({})).toEqual({ branches: false });
    expect(RunDeleteQuery.parse({ branches: 'true' })).toEqual({ branches: true });
    expect(RunDeleteQuery.safeParse({ branches: 'yes' }).success).toBe(false);
    expect(RunDeleted.safeParse({ runId: 'r1', removed: { lines: 3, files: true, branches: ['flowbench/r1'] } }).success).toBe(true);
  });
});
