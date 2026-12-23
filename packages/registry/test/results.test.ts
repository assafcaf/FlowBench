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
    const ran = { form: 'build', hash: pin, compiler: '@flowbench/core 0.1.0' };
    const context = { runner: 'claude-code 2.1', model: 'claude-opus-5-5' };
    const kept = await r.must('result.record', { project: 'm', version: 1, ran, context, task: 'fix the login bug', trials: 10, successes: 7, cost: { tokens: 12_000, usd: 0.5 }, note: 'seed 1', link: 'https://example.com/runs/1' }, { person: 'ana' });
    expect(kept).toMatchObject({ id: 1, project: 'm', version: 1, harness: pin, ran, context, task: 'fix the login bug', trials: 10, successes: 7, cost: { tokens: 12_000, usd: 0.5 }, note: 'seed 1', link: 'https://example.com/runs/1', by: 'ana' });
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
    expect(s.tasks[1]).toEqual({ task: 'b task', installed: 0, records: 2, trials: 20, successes: 10, ...successInterval(10, 20), tokens: { total: 1000, trials: 10 } });
    expect(s.tasks[0]).toEqual({ task: 'a task', installed: 0, records: 1, trials: 4, successes: 4, ...successInterval(4, 4), usd: { total: 2, trials: 4 } });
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
    const wrong = await r.send('result.record', { project: 'm', version: 1, ran: { form: 'build', hash: other }, task: 't', trials: 1, successes: 1 });
    expect(wrong.ok ? undefined : [wrong.error.code, wrong.error.details]).toEqual(['refused', { harness: await pinOf(r, 1) }]);
    expect(wrong.ok ? '' : wrong.error.message).toContain('Record the result against the version whose build ran');
    // an installed harness's hash is the installable form's, never the pin: it is kept as said
    const installed = await r.must('result.record', { project: 'm', version: 1, ran: { form: 'installed', hash: other }, task: 't', trials: 1, successes: 1 });
    expect(installed.ran).toEqual({ form: 'installed', hash: other });
    const broken = await r.send('result.record', { project: 'm', version: 4, task: 't', trials: 1, successes: 1 });
    expect(broken.ok ? undefined : broken.error.code).toBe('refused');
    expect(broken.ok ? '' : broken.error.message).toContain('never compiled');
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
      { ...base, cost: { tokens: REGISTRY_LIMITS.tokens + 1 } },
      { ...base, ran: { form: 'docker', hash: `sha256:${'a'.repeat(64)}` } },
      { ...base, context: { 'Bad Key': 'x' } },
      { ...base, context: Object.fromEntries(Array.from({ length: REGISTRY_LIMITS.contextKeys + 1 }, (_, i) => [`k${String(i)}`, 'v'])) },
      { ...base, link: 'file:///etc/passwd' },
      { ...base, task: 'x'.repeat(REGISTRY_LIMITS.taskChars + 1) },
      { ...base, task: '   ' },
      { ...base, extra: true },
    ]) {
      const a = await r.send('result.record', bad);
      expect(a.ok ? undefined : a.error.code, JSON.stringify(bad).slice(0, 80)).toBe('invalid');
    }
  });

  it('does not move the project’s revision, writes one ResultRecorded event at it, and a draft saved from it still lands (REG86)', async () => {
    const r = rig();
    await versions(r);
    const before = await r.must('project.get', { project: 'm' });
    const events = await r.must('events.read', { after: 0 });
    const kept = await r.must('result.record', { project: 'm', version: 3, task: 't', trials: 3, successes: 2 }, { key: 'k86' });
    await r.must('result.record', { project: 'm', version: 3, task: 't', trials: 3, successes: 2 }, { key: 'k86' });
    expect(await r.must('project.get', { project: 'm' })).toEqual(before);
    const after = await r.must('events.read', { after: events.last });
    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({ seq: events.last + 1, type: 'ResultRecorded', body: { project: 'm', revision: before.revision, version: 3, harness: kept.harness, result: kept.id } });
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

  it('splits a summary by a context key and counts results that ran an installed harness (REG92)', async () => {
    const r = rig();
    await versions(r);
    const hash = `sha256:${'c'.repeat(64)}`;
    await r.must('result.record', { project: 'm', version: 1, context: { model: 'big' }, task: 't', trials: 10, successes: 9 });
    await r.must('result.record', { project: 'm', version: 1, context: { model: 'small' }, ran: { form: 'installed', hash }, task: 't', trials: 10, successes: 4 });
    await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 2, successes: 1 });
    const whole = await r.must('result.summary', { project: 'm', version: 1 });
    expect(whole.tasks).toEqual([{ task: 't', installed: 1, records: 3, trials: 22, successes: 14, ...successInterval(14, 22) }]);
    const split = await r.must('result.summary', { project: 'm', version: 1, by: 'model' });
    expect(split.by).toBe('model');
    expect(split.tasks.map((t) => [t.group, t.trials, t.installed])).toEqual([
      [undefined, 2, 0],
      ['big', 10, 0],
      ['small', 10, 1],
    ]);
    expect(split.all?.trials).toBe(22);
    const bad = await r.send('result.summary', { project: 'm', version: 1, by: "x'); DROP TABLE results; --" });
    expect(bad.ok ? undefined : bad.error.code).toBe('invalid');
  });

  it('withdraws a result: it stays listed, marked, and no summary counts it, and once withdrawn it stays as it was (REG93)', async () => {
    const r = rig();
    await versions(r);
    const keep = await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 10, successes: 9 });
    const typo = await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 100, successes: 0 });
    const out = await r.must('result.withdraw', { project: 'm', result: typo.id, reason: 'typed 100 for 10' }, { person: 'ana' });
    expect(out).toMatchObject({ id: typo.id, withdrawn: { by: 'ana', reason: 'typed 100 for 10' } });
    const again = await r.must('result.withdraw', { project: 'm', result: typo.id, reason: 'another reason' });
    expect(again.withdrawn).toEqual(out.withdrawn);
    expect((await r.must('result.list', { project: 'm', version: 1 })).items.map((x) => [x.id, x.withdrawn?.reason])).toEqual([
      [typo.id, 'typed 100 for 10'],
      [keep.id, undefined],
    ]);
    expect((await r.must('result.summary', { project: 'm', version: 1 })).all).toMatchObject({ records: 1, trials: 10 });
    // one ResultWithdrawn for the first withdrawal, at the project's revision; the repeat writes none
    const p = await r.must('project.get', { project: 'm' });
    const withdrawn = (await r.must('events.read', { after: 0 })).items.filter((e) => e.type === 'ResultWithdrawn');
    expect(withdrawn).toEqual([expect.objectContaining({ body: { project: 'm', revision: p.revision, version: 1, harness: typo.harness, result: typo.id } })]);
    for (const body of [
      { project: 'm', result: 99, reason: 'x' },
      { project: 'nope', result: typo.id, reason: 'x' },
    ]) {
      const a = await r.send('result.withdraw', body);
      expect(a.ok ? undefined : a.error.code).toBe('not_found');
    }
    const key = await r.must('result.withdraw', { project: 'm', result: keep.id, reason: 'once' }, { key: 'w1' });
    const head = (await r.must('events.read', { after: 0 })).last;
    expect(await r.must('result.withdraw', { project: 'm', result: keep.id, reason: 'once' }, { key: 'w1' })).toEqual(key);
    expect((await r.must('events.read', { after: head })).items).toEqual([]);
    const blank = await r.send('result.withdraw', { project: 'm', result: keep.id, reason: '  ' });
    expect(blank.ok ? undefined : blank.error.code).toBe('invalid');
  });

  it('keeps a version’s results when its kept plan becomes unreadable, and still takes new ones (REG94)', async () => {
    const path = file();
    const r = rig({ store: new SqliteRegistryStore(path) });
    await versions(r);
    await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 4, successes: 2 });
    const db = new Database(path);
    db.prepare("UPDATE versions SET compiled = json_set(compiled, '$.plan.format', 'flowbench.runplan/v99') WHERE project = 'm' AND version = 1").run();
    db.close();
    await r.registry.judgePlans();
    expect((await r.must('version.get', { project: 'm', version: 1 })).runnable).toBe(false);
    expect((await r.must('result.summary', { project: 'm', version: 1 })).all?.trials).toBe(4);
    await r.must('result.record', { project: 'm', version: 1, task: 't', trials: 1, successes: 1 });
    expect((await r.must('result.list', { project: 'm', version: 1 })).items).toHaveLength(2);
    // one marked as not compiling today keeps its build, so its pin, too
    await r.must('result.record', { project: 'm', version: 3, task: 't', trials: 3, successes: 3 });
    const db2 = new Database(path);
    db2.prepare("UPDATE versions SET compiled = json_set(compiled, '$.plan.format', 'flowbench.runplan/v99') WHERE project = 'm' AND version = 3").run();
    db2.close();
    await r.store.markRepublish({ project: 'm', version: 3, republish: 'does-not-compile', problems: [{ message: 'It does not compile today.' }] });
    expect((await r.must('version.get', { project: 'm', version: 3 })).runnable).toBe(false);
    expect((await r.must('result.summary', { project: 'm', version: 3 })).all?.trials).toBe(3);
    r.store.close();
  });

  it('reads past an event type a newer Registry wrote, keeping its place in the stream (REG95)', async () => {
    const path = file();
    const r = rig({ store: new SqliteRegistryStore(path) });
    await versions(r);
    const head = (await r.must('events.read', { after: 0, limit: 100 })).last;
    const db = new Database(path);
    db.prepare('INSERT INTO events (seq, id, body) VALUES (?, ?, ?)').run(head + 1, 'future', JSON.stringify({ id: 'future', v: 1, at: '2026-12-02T09:00:00.000Z', stream: 'registry', seq: head + 1, type: 'SomethingNewer', body: { project: 'm', revision: 1 } }));
    db.close();
    const p = await r.must('project.get', { project: 'm' });
    await r.must('project.rename', { project: 'm', expectedRevision: p.revision, name: 'M2' });
    const page = await r.must('events.read', { after: head, limit: 1 });
    expect(page.items).toEqual([]);
    expect(page.last).toBe(head + 1);
    const next = await r.must('events.read', { after: page.last, limit: 10 });
    expect(next.items.map((e) => [e.seq, e.type])).toEqual([[head + 2, 'ProjectRenamed']]);
    // the start-up fixes that read every event still work
    await r.registry.restoreNames();
    r.store.close();
  });
});
