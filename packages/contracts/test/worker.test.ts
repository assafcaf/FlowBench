import { toJSONSchema } from 'zod';
import { describe, expect, it } from 'vitest';
import { FromWorker, PermissionAsk, Progress, ToWorker, WorkerHello, WORKER_CONTRACT, WORKER_SERVICE, parseVersion } from '../src/index.js';

const pinned = { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'demo', base: 'a'.repeat(40), branch: 'b' } };

describe('worker/1 (F16)', () => {
  it('names itself as a service contract the handshake can read', () => {
    // the minor is worked out from the change files (ADR-0055 item 7), never typed here
    expect(parseVersion(WORKER_CONTRACT)).toMatchObject({ service: WORKER_SERVICE, major: 1 });
    expect(WorkerHello.safeParse({ type: 'hello', service: 'worker', contract: WORKER_CONTRACT, client: 'node', capabilities: ['turn'] }).success).toBe(true);
    expect(WorkerHello.safeParse({ type: 'hello', service: 'engine', contract: WORKER_CONTRACT, client: 'node', capabilities: [] }).success).toBe(false);
  });

  it('asks a permission in the shape of the permission report, less its kind and item', () => {
    const permission = Progress.options.find((o) => o.shape.kind.value === 'permission');
    if (permission === undefined) throw new Error('Progress has no permission report');
    const report = toJSONSchema(permission) as { properties: Record<string, unknown>; required: string[] };
    const { kind: _kind, item: _item, ...rest } = report.properties;
    const ask = toJSONSchema(PermissionAsk) as { properties: Record<string, unknown>; required: string[] };
    expect(ask.properties).toEqual(rest);
    expect(ask.required).toEqual(report.required.filter((k) => k !== 'kind' && k !== 'item'));
  });

  it('takes every message the engine sends, and nothing else', () => {
    const good: unknown[] = [
      { type: 'welcome', contract: WORKER_CONTRACT },
      { type: 'refused', message: 'old' },
      { type: 'perform', call: 'e1', runId: 'r1', effect: { kind: 'commit', message: 'm' }, pinned },
      { type: 'abort', call: 'e1' },
      { type: 'answer', call: 'e1', ask: 1, option: 'allow' },
      { type: 'answer', call: 'e1', ask: 1 },
      { type: 'steer', call: 'e1', text: 'left' },
    ];
    for (const m of good) expect(ToWorker.safeParse(m).success).toBe(true);
    const bad: unknown[] = [{ type: 'abort', call: '' }, { type: 'answer', call: 'e1', ask: 0 }, { type: 'steer', call: 'e1', text: '' }, { type: 'perform', call: 'e1', runId: 'r1', effect: { kind: 'nope' }, pinned }, { type: 'abort', call: 'e1', extra: 1 }];
    for (const m of bad) expect(ToWorker.safeParse(m).success).toBe(false);
  });

  it('takes every message a worker sends; a permission never comes as progress', () => {
    const good: unknown[] = [
      { type: 'progress', call: 'e1', progress: { kind: 'text', text: 'hi' } },
      { type: 'permission', call: 'e1', ask: 1, title: 'Write?', options: [{ id: 'y', label: 'Yes' }] },
      { type: 'steerable', call: 'e1', steerable: true },
      { type: 'done', call: 'e1', result: { kind: 'commit' } },
      { type: 'failed', call: 'e1', error: 'no' },
    ];
    for (const m of good) expect(FromWorker.safeParse(m).success).toBe(true);
    const asProgress = FromWorker.safeParse({ type: 'progress', call: 'e1', progress: { kind: 'permission', item: 'p1', title: 'Write?', options: [{ id: 'y', label: 'Yes' }] } });
    expect(asProgress.success ? '' : asProgress.error.issues[0]?.message).toBe('a permission is asked with its own message');
    const bad: unknown[] = [{ type: 'permission', call: 'e1', ask: 1, title: 'Write?', options: [] }, { type: 'failed', call: 'e1', error: '' }, { type: 'done', call: 'e1', result: { kind: 'x' } }];
    for (const m of bad) expect(FromWorker.safeParse(m).success).toBe(false);
  });

  it('worker/1 carries a per-call login env, a limited failure and per-call message numbers', () => {
    const pin = pinned;
    const perform = { type: 'perform', call: 'e1', runId: 'r1', effect: { kind: 'commit', message: 'm' }, pinned: pin, env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' } };
    expect(ToWorker.safeParse(perform).success).toBe(true);
    expect(FromWorker.safeParse({ type: 'failed', call: 'e1', error: 'limit', limited: { resetsAt: '2026-12-06T15:00:00.000Z' } }).success).toBe(true);
    expect(FromWorker.safeParse({ type: 'failed', call: 'e1', error: 'limit', limited: {} }).success).toBe(true);
    expect(FromWorker.safeParse({ type: 'failed', call: 'e1', error: 'limit', limited: { resetsAt: 'soon' } }).success).toBe(false);
    expect(FromWorker.safeParse({ type: 'done', call: 'e1', n: 4, result: { kind: 'commit' } }).success).toBe(true);
    expect(FromWorker.safeParse({ type: 'done', call: 'e1', n: 0, result: { kind: 'commit' } }).success).toBe(false);
  });
});
