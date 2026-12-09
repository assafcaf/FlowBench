/**
 * ADR-0058: a version's build is kept under its pin when it is published, and a run dresses it as
 * it is. Versions published before builds were kept get theirs once, at start (`recordBuilds`):
 * compiled once by today's compiler and recorded as `rebuilt`, or marked to publish again when it
 * no longer compiles. Reads never write.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import type { WorkflowDocument } from '@flowbench/contracts';
import { RECORD_BUILDS, SqliteRegistryStore, buildRecordLine, type Definitions } from '../src/index.js';
import { buildOf, changed, doc, goldenDefinitions, rig, type Rig } from './support.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-registry-builds-'));
  dirs.push(d);
  return join(d, 'registry.sqlite');
}

const OLD = `sha256:${'a'.repeat(64)}`;

/** What a store published before ADR-0058 holds: the version's whole-tree pin and no build. */
function asBeforeBuilds(path: string): void {
  const db = new Database(path);
  db.exec('DELETE FROM builds');
  for (const row of db.prepare('SELECT project, version, compiled FROM versions').all() as Array<{ project: string; version: number; compiled: string }>) {
    const c = JSON.parse(row.compiled) as { runnable: boolean; harness?: string };
    if (c.runnable) db.prepare('UPDATE versions SET compiled = ? WHERE project = ? AND version = ?').run(JSON.stringify({ ...c, harness: OLD }), row.project, row.version);
  }
  db.close();
}

/** A compiler that cannot build anything any more. */
function refusing(): Definitions & { calls: number } {
  const d = {
    compiler: '@flowbench/core 9.0.0 (refuses)',
    calls: 0,
    compile(_: WorkflowDocument): Promise<unknown> {
      d.calls++;
      return Promise.resolve({ runnable: false, problems: [{ rule: 'F31', level: 'error', message: 'Block Plan uses a field this compiler no longer reads.' }] });
    },
  };
  return d;
}

async function published(r: Rig, id: string, d: WorkflowDocument): Promise<void> {
  await r.must('project.create', { project: id, name: id, doc: d, note: 'first' });
}

describe('builds (ADR-0058)', () => {
  it('keeps the build a version is published with, and gives it to a run with its pin (REG70)', async () => {
    const r = rig();
    await published(r, 'm', doc('mini'));
    const plan = await r.must('version.plan', { project: 'm', version: 1 });
    const b = await r.must('version.build', { project: 'm', version: 1 });
    expect(b).toEqual({ project: 'm', version: 1, harness: plan.harness, build: buildOf('mini', r.definitions.compiler) });
    const list = await r.must('version.list', { project: 'm' });
    expect(list.items[0]?.rebuilt).toBeUndefined();
    expect(list.items[0]?.republish).toBeUndefined();
  });

  it('a version that does not compile has no build to give (REG71)', async () => {
    const r = rig();
    await published(r, 'm', changed(doc('mini'), 'broken'));
    const b = await r.send('version.build', { project: 'm', version: 1 });
    expect(b.ok ? 'answered' : b.error.code).toBe('refused');
  });

  it('records each older version’s build once, at start, rebuilt with today’s compiler, and a read never writes (REG72)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await published(first, 'm', doc('mini'));
    await published(first, 'f', doc('feature'));
    await published(first, 'x', changed(doc('mini'), 'broken')); // never compiled: left as it is
    first.store.close();
    asBeforeBuilds(path);

    // before the upgrade: a read finds no build and changes nothing
    const today = goldenDefinitions({ compiler: '@flowbench/core 2.0.0 (golden plans)' });
    const before = rig({ store: new SqliteRegistryStore(path), definitions: today });
    const missing = await before.send('version.build', { project: 'm', version: 1 });
    expect(missing.ok ? 'answered' : missing.error.code).toBe('not_found');
    expect(today.calls).toBe(0);

    const done = await before.registry.recordBuilds();
    expect(done.map((d) => [d.project, d.outcome])).toEqual([
      ['f', 'recorded'],
      ['m', 'recorded'],
    ]);
    for (const d of done) expect(buildRecordLine(d)).toMatch(/build recorded with today's compiler/);
    const m = await before.must('version.build', { project: 'm', version: 1 });
    expect(m.build).toEqual(buildOf('mini', today.compiler));
    const plan = await before.must('version.plan', { project: 'm', version: 1 });
    expect(plan.harness).toBe(m.harness);
    expect(plan.harness).not.toBe(OLD);
    const [head] = (await before.must('version.list', { project: 'm' })).items;
    expect(head).toMatchObject({ compiler: today.compiler, rebuilt: { compiler: today.compiler, previous: OLD } });
    expect((await before.must('version.get', { project: 'x', version: 1 })).republish).toBeUndefined();

    // once: the next start does nothing, and never compiles the version again
    const calls = today.calls;
    expect(await before.registry.recordBuilds()).toEqual([]);
    expect(today.calls).toBe(calls);
    expect(await before.store.fixDone(RECORD_BUILDS)).toBeDefined();
    before.store.close();
  });

  it('a version today’s compiler cannot build is marked to publish again, and a run of it is refused saying so (REG73)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await published(first, 'm', doc('mini'));
    first.store.close();
    asBeforeBuilds(path);

    const r = rig({ store: new SqliteRegistryStore(path), definitions: refusing() });
    const records = await r.registry.recordBuilds();
    expect(records.map((d) => d.outcome)).toEqual(['republish']);
    // the log says why, with the compiler's first problem
    expect(records[0]?.problem).toBe('Block Plan uses a field this compiler no longer reads.');
    if (records[0]) expect(buildRecordLine(records[0])).toContain('(Block Plan uses a field this compiler no longer reads.)');
    const v = await r.must('version.get', { project: 'm', version: 1 });
    expect(v).toMatchObject({ runnable: false, republish: 'does-not-compile' });
    // the reason is kept with its rule, so it can be grouped and looked up
    expect((await r.must('version.get', { project: 'm', version: 1 })).problems).toEqual([{ rule: 'F31', message: 'Block Plan uses a field this compiler no longer reads.' }]);
    expect(records[0]?.rule).toBe('F31');
    const plan = await r.send('version.plan', { project: 'm', version: 1 });
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error.code).toBe('refused');
      expect(plan.error.details).toMatchObject({ republish: 'does-not-compile' });
      expect(plan.error.message).toMatch(/Open it as a draft, fix it and publish\.$/);
    }
    r.store.close();
  });

  it('a compiler that does not answer leaves the upgrade unrecorded, so the next start goes on (REG74)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await published(first, 'm', doc('mini'));
    first.store.close();
    asBeforeBuilds(path);

    const down: Definitions & { calls: number } = { compiler: 'down', calls: 0, compile: () => Promise.reject(new Error('connection refused')) };
    const r = rig({ store: new SqliteRegistryStore(path), definitions: down });
    await expect(r.registry.recordBuilds()).rejects.toThrow(/connection refused/);
    expect(await r.store.fixDone(RECORD_BUILDS)).toBeUndefined();
    r.store.close();
  });
});
