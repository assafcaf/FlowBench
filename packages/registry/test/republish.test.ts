/**
 * P7-2 under ADR-0058: why a version cannot run as it is kept, and the way on. A version whose kept
 * plan is in a format this FlowBench cannot read is judged at start: `plan-unreadable` when its
 * document compiles today (`version.republish` publishes it again as the next version, unchanged,
 * with today's build), `does-not-compile` when it does not (fix it in a draft). `version.republish`
 * refuses every other version, naming why.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { RUN_PLAN_FORMAT, type WorkflowDocument } from '@flowbench/contracts';
import { SqliteRegistryStore, planJudgementLine, type Definitions } from '../src/index.js';
import { buildOf, changed, doc, rig } from './support.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-registry-republish-'));
  dirs.push(d);
  return join(d, 'registry.sqlite');
}

const NEWER = 'flowbench.runplan/v2';

/** What a FlowBench with another plan format kept for every runnable version: its plan in `format`. */
function keptIn(path: string, format: string): void {
  const db = new Database(path);
  for (const row of db.prepare('SELECT project, version, compiled FROM versions WHERE runnable = 1').all() as Array<{ project: string; version: number; compiled: string }>) {
    const c = JSON.parse(row.compiled) as { plan: Record<string, unknown> };
    db.prepare('UPDATE versions SET compiled = ? WHERE project = ? AND version = ?').run(JSON.stringify({ ...c, plan: { ...c.plan, format, extra: 'a field of that format' } }), row.project, row.version);
  }
  db.close();
}

/** A store before P7-2: it marked a version that does not compile `build-missing`. */
function markedBuildMissing(path: string): void {
  const db = new Database(path);
  db.prepare('UPDATE versions SET runnable = 0, compiled = ?').run(JSON.stringify({ runnable: false, problems: [{ rule: 'F31', message: 'Block Plan uses a field this compiler no longer reads.' }], republish: 'build-missing' }));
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

describe('a version whose kept plan this FlowBench cannot read (P7-2)', () => {
  it('is judged at start: it compiles today, so it is marked plan-unreadable and a run of it is refused saying to publish it again (REG75)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await first.must('project.create', { project: 'm', name: 'm', doc: doc('mini'), note: 'first' });
    await first.must('project.create', { project: 'x', name: 'x', doc: changed(doc('mini'), 'broken'), note: 'never compiled' });
    first.store.close();
    keptIn(path, NEWER);

    const r = rig({ store: new SqliteRegistryStore(path) });
    // before it is judged: not runnable, with the format as its problem, and no reason yet
    const unjudged = await r.must('version.get', { project: 'm', version: 1 });
    expect(unjudged).toMatchObject({ runnable: false, problems: [{ message: `Its run plan is in the format ${NEWER}, which this FlowBench cannot read (it reads ${RUN_PLAN_FORMAT}).` }] });
    expect(unjudged.republish).toBeUndefined();
    expect((await r.must('version.list', { project: 'm' })).items[0]?.runnable).toBe(false);

    const judged = await r.registry.judgePlans();
    expect(judged).toEqual([{ project: 'm', version: 1, format: NEWER, republish: 'plan-unreadable' }]);
    expect(planJudgementLine(judged[0] ?? { project: '', version: 1, format: '', republish: 'plan-unreadable' })).toBe(`Registry: v1 of m: its run plan is in the format ${NEWER}, which this FlowBench cannot read; it compiles today, so publishing it again as a new version makes it run.`);
    expect((await r.must('version.list', { project: 'm' })).items[0]).toMatchObject({ runnable: false, republish: 'plan-unreadable' });
    const plan = await r.send('version.plan', { project: 'm', version: 1 });
    expect(plan).toMatchObject({ ok: false, error: { code: 'refused', message: "v1 of m keeps a run plan in a format this FlowBench cannot read. Publish it again as v2: the same workflow, built by today's compiler.", details: { republish: 'plan-unreadable' } } });
    expect(await r.send('version.build', { project: 'm', version: 1 })).toMatchObject({ ok: false, error: { code: 'refused' } });
    // once judged, never again; what it compiled to is kept as it was
    const calls = r.definitions.calls;
    expect(await r.registry.judgePlans()).toEqual([]);
    expect(r.definitions.calls).toBe(calls);
    const db = new Database(path, { readonly: true });
    const kept = JSON.parse((db.prepare("SELECT compiled FROM versions WHERE project = 'm'").get() as { compiled: string }).compiled) as { plan: { format: string; extra: string } };
    db.close();
    expect(kept.plan).toMatchObject({ format: NEWER, extra: 'a field of that format' });
    r.store.close();
  });

  it('is published again as the next version, unchanged, with today’s build, and the old one is kept as it was (REG76)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await first.must('project.create', { project: 'm', name: 'm', doc: doc('mini'), note: 'first' });
    first.store.close();
    keptIn(path, NEWER);
    const r = rig({ store: new SqliteRegistryStore(path), ids: 'n' });
    await r.registry.judgePlans();

    const before = await r.must('draft.get', { project: 'm' });
    const v2 = await r.must('version.republish', { project: 'm', expectedRevision: before.revision, version: 1 }, { person: 'assaf' });
    const v1 = await r.must('version.get', { project: 'm', version: 1 });
    expect(v2).toMatchObject({ version: 2, hash: v1.hash, runnable: true, by: 'assaf', note: `v1 published again, unchanged: its run plan was in a format this FlowBench cannot read, so ${r.definitions.compiler} built it again.` });
    expect(v2.republish).toBeUndefined();
    const plan = await r.must('version.plan', { project: 'm', version: 2 });
    expect(plan.plan.format).toBe(RUN_PLAN_FORMAT);
    expect((await r.must('version.build', { project: 'm', version: 2 })).build).toEqual(buildOf('mini', r.definitions.compiler));
    // the draft held this very document, so it now stands on v2; v1 is as it was
    const after = await r.must('draft.get', { project: 'm' });
    expect([after.hash, after.basedOn]).toEqual([before.hash, 2]);
    expect((await r.must('version.get', { project: 'm', version: 1 })).republish).toBe('plan-unreadable');
    const events = await r.must('events.read', { after: 0, limit: 10 });
    expect(events.items.at(-1)).toMatchObject({ type: 'VersionPublished', body: { version: 2, runnable: true, republishOf: 1 } });
    // nothing more to publish again: v2 runs as it is
    expect(await r.send('version.republish', { project: 'm', expectedRevision: after.revision, version: 2 })).toMatchObject({ ok: false, error: { code: 'refused', message: 'v2 of m runs as it is kept, so there is nothing to publish again.' } });
    r.store.close();
  });

  it('that does not compile today is marked does-not-compile, and publishing it again is refused, naming the problem (REG77)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    const p = await first.must('project.create', { project: 'm', name: 'm', doc: doc('mini'), note: 'first' });
    first.store.close();
    keptIn(path, 'flowbench.runplan/v0');
    const r = rig({ store: new SqliteRegistryStore(path), definitions: refusing() });
    const judged = await r.registry.judgePlans();
    expect(judged).toEqual([{ project: 'm', version: 1, format: 'flowbench.runplan/v0', republish: 'does-not-compile', problem: 'Block Plan uses a field this compiler no longer reads.', rule: 'F31' }]);
    expect(planJudgementLine(judged[0] ?? { project: '', version: 1, format: '', republish: 'does-not-compile' })).toContain("today's compiler cannot build it (Block Plan uses a field this compiler no longer reads.); open it as a draft, fix it and publish.");
    expect(await r.must('version.get', { project: 'm', version: 1 })).toMatchObject({ runnable: false, republish: 'does-not-compile', problems: [{ rule: 'F31', message: 'Block Plan uses a field this compiler no longer reads.' }] });
    const again = await r.send('version.republish', { project: 'm', expectedRevision: p.revision, version: 1 });
    expect(again).toMatchObject({ ok: false, error: { code: 'refused', message: 'v1 of m does not compile, so publishing it again would not make it run. The first problem: Block Plan uses a field this compiler no longer reads. Open it as a draft, fix it and publish.', details: { republish: 'does-not-compile' } } });
    const plan = await r.send('version.plan', { project: 'm', version: 1 });
    expect(plan).toMatchObject({ ok: false, error: { code: 'refused', details: { republish: 'does-not-compile' } } });
    if (!plan.ok) expect(plan.error.message).toMatch(/Open it as a draft, fix it and publish\.$/);
    expect((await r.must('version.list', { project: 'm' })).items).toHaveLength(1);
    r.store.close();
  });

  it('a version an older store marked build-missing reads as does-not-compile (REG78)', async () => {
    const path = file();
    const first = rig({ store: new SqliteRegistryStore(path) });
    await first.must('project.create', { project: 'm', name: 'm', doc: doc('mini'), note: 'first' });
    first.store.close();
    markedBuildMissing(path);
    const r = rig({ store: new SqliteRegistryStore(path) });
    expect((await r.must('version.list', { project: 'm' })).items[0]).toMatchObject({ runnable: false, republish: 'does-not-compile' });
    expect((await r.must('version.get', { project: 'm', version: 1 })).republish).toBe('does-not-compile');
    r.store.close();
  });

  it('is refused for a version that never compiled, one that is not there, and at a stale revision (REG79)', async () => {
    const r = rig();
    const p = await r.must('project.create', { project: 'x', name: 'x', doc: changed(doc('mini'), 'broken'), note: 'never compiled' });
    const never = await r.send('version.republish', { project: 'x', expectedRevision: p.revision, version: 1 });
    expect(never).toMatchObject({ ok: false, error: { code: 'refused' } });
    if (!never.ok) {
      expect(never.error.message).toMatch(/^v1 of x does not compile, so publishing it again would not make it run\. The first problem: .+ Open it as a draft, fix it and publish\.$/);
      expect(never.error.details).not.toHaveProperty('republish');
    }
    expect(await r.send('version.republish', { project: 'x', expectedRevision: p.revision, version: 9 })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await r.send('version.republish', { project: 'x', expectedRevision: p.revision + 5, version: 1 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await r.must('version.list', { project: 'x' })).items).toHaveLength(1);
  });
});
