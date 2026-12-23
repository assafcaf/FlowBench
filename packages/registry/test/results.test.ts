/**
 * ADR-0064: results on a version. Whoever ran a version's harness records what it achieved; the
 * Registry keeps it under the version's harness pin, rolls it up per task with a 95% interval, and
 * never moves the project's revision for it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { REGISTRY_LIMITS, successInterval } from '@flowbench/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteRegistryStore } from '../src/index.js';
import { changed, doc, envelope, rig, type Rig } from './support.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-registry-results-'));
  dirs.push(d);
  return join(d, 'registry.sqlite');
}

/** A project `m` with v1 (mini), v2 (mini again, one word changed: the same harness), v3 (feature: another harness) and v4 (does not compile). */
async function versions(r: Rig): Promise<void> {
  await r.must('project.create', { project: 'm', name: 'M', doc: doc('mini'), note: 'first' });
  let rev = 1;
  for (const d of [changed(doc('mini'), 'shorter'), doc('feature'), changed(doc('mini'), 'broken on purpose')]) {
    await r.must('draft.save', { project: 'm', expectedRevision: rev, doc: d });
    const v = await r.must('version.publish', { project: 'm', expectedRevision: rev + 1, note: '' });
    rev = (await r.must('project.get', { project: 'm' })).revision;
    expect(v.version).toBeGreaterThan(1);
  }
}

const pinOf = async (r: Rig, version: number): Promise<string> => (await r.must('version.plan', { project: 'm', version })).harness;

describe('results on a version (ADR-0064)', () => {
  it('keeps a result under the version’s harness pin and answers it with who recorded it and when (REG80)', async () => {
    const r = rig();
    await versions(r);
    const pin = await pinOf(r, 1);
    const kept = await r.must('result.record', { project: 'm', version: 1, harness: pin, task: 'open the drawer', trials: 10, successes: 7, cost: { tokens: 12_000, usd: 0.5 }, note: 'seed 1', link: 'https://example.com/runs/1' }, { person: 'ana' });
    expect(kept).toMatchObject({ id: 1, project: 'm', version: 1, harness: pin, task: 'open the drawer', trials: 10, successes: 7, cost: { tokens: 12_000, usd: 0.5 }, note: 'seed 1', link: 'https://example.com/runs/1', by: 'ana' });
    const list = await r.must('result.list', { project: 'm', version: 1 });
    expect(list.items).toEqual([kept]);
    expect(list.next).toBeUndefined();
  });

  it('rolls results up per task with the 95% Wilson interval, and costs over the trials that reported them (REG81)', async () => {
    const r = rig();
    await versions(r);
    await r.must('result.record', { project: 'm', version: 1, task: 'b task', trials: 10, successes: 7, cost: { tokens: 1000 } });
    await r.must('result.record', { project: 'm', version: 1, task: 'b task', trials: 10, successes: 3 });
    await r.must('result.record', { project: 'm', version: 1, task: 'a task', trials: 4, successes: 4, cost: { usd: 2 } });
    const s = await r.must('result.summary', { project: 'm', version: 1 });
    expect(s.tasks.map((t) => t.task)).toEqual(['a task', 'b task']);
    expect(s.tasks[1]).toEqual({ task: 'b task', records: 2, trials: 20, successes: 10, ...successInterval(10, 20), tokens: { total: 1000, trials: 10 } });
    expect(s.tasks[0]).toEqual({ task: 'a task', records: 1, trials: 4, successes: 4, ...successInterval(4, 4), usd: { total: 2, trials: 4 } });
    expect(s.all).toEqual({ records: 3, trials: 24, successes: 14, ...successInterval(14, 24), tokens: { total: 1000, trials: 10 }, usd: { total: 2, trials: 4 } });
    const empty = await r.must('result.summary', { project: 'm', version: 3 });
    expect(empty.tasks).toEqual([]);
    expect(empty.all).toBeUndefined();
  });

  it('shares results between versions with one harness, and keeps another harness’s apart (REG82)', async () => {
    const r = rig();
    await versions(r);
    expect(await pinOf(r, 2)).toBe(await pinOf(r, 1));
    expect(await pinOf(r, 3)).not.toBe(await pinOf(r, 1));
    await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 2, successes: 1 });
    await r.must('result.record', { project: 'm', version: 3, task: 't', trials: 5, successes: 5 });
    expect((await r.must('result.list', { project: 'm', version: 2 })).items.map((x) => [x.version, x.trials])).toEqual([[1, 2]]);
    expect((await r.must('result.summary', { project: 'm', version: 3 })).all?.trials).toBe(5);
  });

  it('lists results newest first, a page at a time (REG83)', async () => {
    const r = rig();
    await versions(r);
    for (let i = 1; i <= 5; i++) await r.must('result.record', { project: 'm', version: 1, task: `t${String(i)}`, trials: i, successes: 0 });
    const first = await r.must('result.list', { project: 'm', version: 1, limit: 2 });
    expect(first.items.map((x) => x.task)).toEqual(['t5', 't4']);
    expect(first.next).toBe(4);
    const rest = await r.must('result.list', { project: 'm', version: 1, before: 4, limit: 10 });
    expect(rest.items.map((x) => x.task)).toEqual(['t3', 't2', 't1']);
    expect(rest.next).toBeUndefined();
  });

  it('refuses a result for another harness, a version that cannot run, a version or project that is not there (REG84)', async () => {
    const r = rig();
    await versions(r);
    const other = await pinOf(r, 3);
    const wrong = await r.send('result.record', { project: 'm', version: 1, harness: other, task: 't', trials: 1, successes: 1 });
    expect(wrong.ok ? undefined : [wrong.error.code, wrong.error.details]).toEqual(['refused', { harness: await pinOf(r, 1) }]);
    expect(wrong.ok ? '' : wrong.error.message).toContain('Record the result against the version whose harness ran it');
    const broken = await r.send('result.record', { project: 'm', version: 4, task: 't', trials: 1, successes: 1 });
    expect(broken.ok ? undefined : broken.error.code).toBe('refused');
    expect(broken.ok ? '' : broken.error.message).toContain('has no harness');
    const missing = await r.send('result.record', { project: 'm', version: 9, task: 't', trials: 1, successes: 1 });
    expect(missing.ok ? undefined : missing.error.code).toBe('not_found');
    const nobody = await r.send('result.record', { project: 'nope', version: 1, task: 't', trials: 1, successes: 1 });
    expect(nobody.ok ? undefined : nobody.error.code).toBe('not_found');
    const p = await r.must('project.get', { project: 'm' });
    await r.must('project.delete', { project: 'm', expectedRevision: p.revision });
    const retired = await r.send('result.list', { project: 'm', version: 1 });
    expect(retired.ok ? undefined : retired.error.code).toBe('not_found');
  });

  it('refuses a body that breaks the contract: more successes than trials, an empty cost, a link that is not http(s), a long task (REG85)', async () => {
    const r = rig();
    await versions(r);
    const base = { project: 'm', version: 1, task: 't', trials: 2, successes: 1 };
    for (const bad of [
      { ...base, successes: 3 },
      { ...base, trials: 0, successes: 0 },
      { ...base, trials: REGISTRY_LIMITS.trials + 1 },
      { ...base, cost: {} },
      { ...base, cost: { tokens: -1 } },
      { ...base, link: 'file:///etc/passwd' },
      { ...base, task: 'x'.repeat(REGISTRY_LIMITS.taskChars + 1) },
      { ...base, task: '   ' },
      { ...base, extra: true },
    ]) {
      const a = await r.send('result.record', bad);
      expect(a.ok ? undefined : a.error.code, JSON.stringify(bad).slice(0, 80)).toBe('invalid');
    }
  });

  it('does not move the project’s revision or its events, and a draft saved from it still lands (REG86)', async () => {
    const r = rig();
    await versions(r);
    const before = await r.must('project.get', { project: 'm' });
    const events = await r.must('events.read', { after: 0 });
    await r.must('result.record', { project: 'm', version: 3, task: 't', trials: 3, successes: 2 });
    expect(await r.must('project.get', { project: 'm' })).toEqual(before);
    expect(await r.must('events.read', { after: 0 })).toEqual(events);
    await r.must('draft.save', { project: 'm', expectedRevision: before.revision, doc: doc('mini') });
  });

  it('records once per idempotency key, and refuses the key for another result (REG87)', async () => {
    const r = rig();
    await versions(r);
    const body = { project: 'm', version: 1, task: 't', trials: 3, successes: 2 };
    const a = await r.must('result.record', body, { key: 'once' });
    const b = await r.must('result.record', body, { key: 'once' });
    expect(b).toEqual(a);
    expect((await r.must('result.list', { project: 'm', version: 1 })).items).toHaveLength(1);
    const other = await r.send('result.record', { ...body, successes: 3 }, { key: 'once' });
    expect(other.ok ? undefined : other.error.code).toBe('refused');
    // a key answered by the store inside its own transaction (two Registries on one store) is replayed too
    const second = rig({ store: r.store });
    expect(await second.must('result.record', body, { key: 'once' })).toEqual(a);
  });

  it('refuses a result past the bounds of one harness, and records nothing (REG88)', async () => {
    const path = file();
    const r = rig({ store: new SqliteRegistryStore(path) });
    await versions(r);
    const pin = await pinOf(r, 1);
    const fill = (n: number, task: (i: number) => string): void => {
      const db = new Database(path);
      const ins = db.prepare("INSERT INTO results (project, version, harness, task, trials, successes, at, by_whom) VALUES ('m', 1, ?, ?, 1, 1, '2026-12-02T09:00:00.000Z', 'test')");
      db.transaction(() => {
        for (let i = 0; i < n; i++) ins.run(pin, task(i));
      })();
      db.close();
    };
    fill(REGISTRY_LIMITS.resultTasks, (i) => `task ${String(i)}`);
    const tasks = await r.send('result.record', { project: 'm', version: 1, task: 'one more', trials: 1, successes: 1 });
    expect(tasks.ok ? undefined : [tasks.error.code, tasks.error.details]).toEqual(['refused', { bound: 'tasks' }]);
    // a task it has already is still taken
    await r.must('result.record', { project: 'm', version: 1, task: 'task 0', trials: 1, successes: 1 });
    fill(REGISTRY_LIMITS.results - REGISTRY_LIMITS.resultTasks - 1, () => 'task 1');
    const results = await r.send('result.record', { project: 'm', version: 1, task: 'task 0', trials: 1, successes: 1 });
    expect(results.ok ? undefined : [results.error.code, results.error.details]).toEqual(['refused', { bound: 'results' }]);
    // another harness of the same project is not full
    await r.must('result.record', { project: 'm', version: 3, task: 'one more', trials: 1, successes: 1 });
    r.store.close();
  });

  it('is a command: without an idempotency key it is refused (REG89)', async () => {
    const r = rig();
    await versions(r);
    const { idempotencyKey: _k, ...env } = envelope('result.record', { project: 'm', version: 1, task: 't', trials: 1, successes: 1 });
    const a = await r.registry.handle(env);
    expect(a.ok ? undefined : a.error.code).toBe('invalid');
  });
});
