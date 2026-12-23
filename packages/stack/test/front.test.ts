import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WorkflowDocument } from '@flowbench/contracts';
import { openRegistry, type Registry } from '@flowbench/registry';
import { DERIVED_NAMES_FIX, adoptDerivedDoc, openFront, recordBuilds, restoreNames, upgradeDrafts } from '../src/front.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-front-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
const definitions = { compiler: 'none', compile: () => Promise.reject(new Error('not used')) };
const quiet = { report: () => undefined, now: () => '2026-12-03T00:00:00.000Z' };

describe('the Gateway process modules (openFront)', () => {
  it('opens the Registry and the Library each in its own folder, and closes both', () => {
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'registry'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'library') }, { definitions, ...quiet });
    expect(f.registry.database).toBe(join(TMP, 'registry', 'registry.sqlite'));
    expect(f.library.database).toBe(join(TMP, 'library', 'library.sqlite'));
    f.close();
  });

  it('opens the Compiler on the kit when no definitions are given', () => {
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r2'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l2') }, quiet);
    f.close();
  });

  it('refuses naming the variable, and closes the Registry when the Library cannot start', () => {
    expect(() => openFront({ FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l3') }, { definitions, ...quiet })).toThrow(/FLOWBENCH_REGISTRY_DATA_DIR/);
    expect(() => openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r4'), FLOWBENCH_LIBRARY_DATA_DIR: 'relative' }, { definitions, ...quiet })).toThrow(/FLOWBENCH_LIBRARY_DATA_DIR/);
    // the Registry's database was closed: it opens again
    openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r4'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l4') }, { definitions, ...quiet }).close();
  });
});

describe('the drafts upgrade at start (QA P13-4)', () => {
  /** The example as a file saved before ADR-0052 (its End stores the name it shows), and as the old editor rewrote it on open. */
  const migrated = WorkflowDocument.parse(JSON.parse(readFileSync(new URL('../../../examples/pad-like/workflow.json', import.meta.url), 'utf8')));
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const named = (s: unknown): unknown => (isRecord(s) && s['kind'] === 'end' && s['name'] === undefined ? { ...s, name: 'Done' } : s);
  const older: WorkflowDocument = { ...migrated, workflows: migrated.workflows.map((w) => (isRecord(w) && Array.isArray(w['steps']) ? { ...w, steps: w['steps'].map(named) } : w)) };

  const ask = async (registry: Registry, type: string, body: unknown) => {
    const r = await registry.handle({ id: randomUUID(), type, v: 1, at: quiet.now(), by: { client: 'test' }, idempotencyKey: randomUUID(), body });
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };
  const env = { FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r5'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l5') };
  const definitions = { compiler: 'test', compile: () => Promise.resolve({ runnable: false, problems: [{ message: 'not compiled here' }] }) };

  it('a stray draft the old editor wrote on open reads as no change once upgraded, and a save in the old format is upgraded as it is written', async () => {
    // the store as the PC has it: written before the upgrade, with the draft the old editor saved on open
    const old = openRegistry({ nodeVersion: process.versions.node, env, definitions, now: quiet.now, newId: randomUUID, onError: () => undefined, version: '0.1.0', upgrade: () => undefined });
    if (!old.ok) throw new Error(old.error.message);
    await ask(old.value.registry, 'project.create', { project: 'mp', name: 'matt-peacock', doc: older, note: 'imported' });
    await ask(old.value.registry, 'draft.save', { project: 'mp', expectedRevision: 1, doc: migrated });
    expect(await ask(old.value.registry, 'project.get', { project: 'mp' })).toMatchObject({ draftChanged: true });
    old.value.store.close();

    const f = openFront(env, { definitions, ...quiet });
    try {
      const lines: string[] = [];
      await upgradeDrafts(f, (l) => lines.push(l), (what, e) => { throw new Error(`${what}: ${String(e)}`); });
      expect(lines).toEqual([`Registry: ${DERIVED_NAMES_FIX}: project mp's draft differed from the version it started from only in format; it is that version again.`]);
      expect(await ask(f.registry.registry, 'project.get', { project: 'mp' })).toMatchObject({ draftChanged: false });
      await upgradeDrafts(f, (l) => lines.push(l), (what, e) => { throw new Error(`${what}: ${String(e)}`); });
      expect(lines.length).toBe(1);
      // the same save again, now: upgraded as it is written, so still no change
      const p = await ask(f.registry.registry, 'project.get', { project: 'mp' });
      const revision = typeof p === 'object' && p !== null && 'revision' in p && typeof p.revision === 'number' ? p.revision : 0;
      await ask(f.registry.registry, 'draft.save', { project: 'mp', expectedRevision: revision, doc: migrated });
      expect(await ask(f.registry.registry, 'project.get', { project: 'mp' })).toMatchObject({ draftChanged: false });
      expect(adoptDerivedDoc(older)?.what).toBe('1 block name and 0 port lists the app works out were dropped');
      expect(adoptDerivedDoc(migrated)).toBeUndefined();
    } finally {
      f.close();
    }
  });

  it('says what it dropped in words, and a failure is reported while the service starts', async () => {
    const ported = (d: WorkflowDocument): WorkflowDocument => ({ ...d, workflows: d.workflows.map((w) => (isRecord(w) && Array.isArray(w['steps']) ? { ...w, steps: w['steps'].map((x: unknown) => (isRecord(x) && x['kind'] === 'workflow' ? { ...x, inputs: [] } : x)) } : w)) });
    expect(adoptDerivedDoc(ported(migrated))?.what).toBe('0 block names and 1 port list the app works out were dropped');
    expect(adoptDerivedDoc(ported(older))?.what).toBe('1 block name and 1 port list the app works out were dropped');
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r6'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l6') }, { definitions, ...quiet });
    f.close();
    const reported: string[] = [];
    await upgradeDrafts(f, () => undefined, (what) => reported.push(what));
    expect(reported).toEqual(['registry: upgrading drafts to the current format']);
  });
});

describe('the other one-time fixes at start', () => {
  it('give back names and record builds with nothing to do on a new store, and a failure is reported while the service starts', async () => {
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r7'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l7') }, { definitions, ...quiet });
    const lines: string[] = [];
    const fail = (what: string, e?: unknown): void => { throw new Error(`${what}: ${String(e)}`); };
    await restoreNames(f, (l) => lines.push(l), fail);
    await recordBuilds(f, (l) => lines.push(l), fail);
    expect(lines).toEqual([]);
    f.close();
    const reported: string[] = [];
    await restoreNames(f, () => undefined, (what) => reported.push(what));
    await recordBuilds(f, () => undefined, (what) => reported.push(what));
    expect(reported).toEqual(['registry: giving back names an old publish overwrote', 'registry: recording the builds of versions published before builds were kept', 'registry: judging versions whose run plan is in a format this FlowBench cannot read']);
  });
});
