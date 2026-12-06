/** The Registry client (every answer proven) and the one-time import of the old browser storage. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { fetchTransport, REGISTRY_DOOR, RegistryError, registryClient } from '../../src/registry/client';
import { afterImport, importLegacy, LEGACY, legacyPlan } from '../../src/registry/legacy';
import { exampleDoc } from '../../src/store/persist';
import { inProcess, memoryStorage } from './support';

const named = (d: WorkflowFile, description: string): WorkflowFile => ({ ...d, harness: { ...d.harness, description } });

describe('the client', () => {
  it('sends {type, v, body} to the door, a key header on commands only, and proves the answer', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const answer = { items: [], next: undefined };
    const f = ((url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
    }) as typeof fetch;
    const c = registryClient(fetchTransport(REGISTRY_DOOR, f), () => 'key-1');
    expect(await c.listProjects()).toEqual([]);
    expect(calls[0]).toEqual({ url: REGISTRY_DOOR, headers: { 'content-type': 'application/json', 'flowbench-client': 'web' }, body: { type: 'project.list', v: 1, body: { limit: 100 } } });
    // A command: its key rides in the header; the body holds no id, time, actor or key.
    await expect(c.deleteProject('p1', 1)).rejects.toThrow(/shape this app does not read/);
    expect(calls[1]!.headers['idempotency-key']).toBe('key-1');
    expect(calls[1]!.body).toEqual({ type: 'project.delete', v: 1, body: { project: 'p1', expectedRevision: 1 } });
  });

  it('ADR-0055: reads an answer, or a refusal, with fields a newer Registry added, without them', async () => {
    const newer = ((_url: string, init: RequestInit) => {
      const type = (JSON.parse(String(init.body)) as { type: string }).type;
      return Promise.resolve(type === 'project.list' ? new Response(JSON.stringify({ items: [], fromTheFuture: true }), { status: 200 }) : new Response(JSON.stringify({ code: 'not_found', message: 'No p9.', retryable: false, hint: 'new' }), { status: 404 }));
    }) as typeof fetch;
    expect(await registryClient(fetchTransport(REGISTRY_DOOR, newer)).listProjects()).toEqual([]);
    const e = await registryClient(fetchTransport(REGISTRY_DOOR, newer)).getProject('p9').catch((x: unknown) => x);
    expect((e as RegistryError).error).toEqual({ code: 'not_found', message: 'No p9.', retryable: false });
  });

  it('turns a refusal into a RegistryError, and no answer into "can\'t be reached"', async () => {
    const refused = (() => Promise.resolve(new Response(JSON.stringify({ code: 'not_found', message: 'There is no project p9 in the Registry.', retryable: false }), { status: 404 }))) as typeof fetch;
    const e = await registryClient(fetchTransport(REGISTRY_DOOR, refused)).getProject('p9').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RegistryError);
    expect((e as RegistryError).code).toBe('not_found');
    expect((e as RegistryError).unreachable).toBe(false);
    const html = (() => Promise.resolve(new Response('<html>Not found</html>', { status: 404 }))) as typeof fetch;
    const down = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    for (const f of [html, down]) {
      const u = await registryClient(fetchTransport(REGISTRY_DOOR, f)).listProjects().catch((x: unknown) => x);
      expect((u as RegistryError).unreachable).toBe(true);
      expect((u as RegistryError).message).toMatch(/can't be reached/);
    }
  });

  it('works against the real Registry in process', async () => {
    const r = inProcess();
    const c = registryClient(r.transport);
    const made = await c.createProject('p1', 'pad-like', exampleDoc(), 'Starting point');
    expect(made).toMatchObject({ project: 'p1', revision: 1, latest: 1, draftChanged: false });
    expect((await c.listVersions('p1')).map((v) => v.version)).toEqual([1]);
    expect(r.sent.filter((s) => s.key).map((s) => s.type)).toEqual(['project.create']);
  });

  it('gets the one starter project however many tabs ask for it (G18)', async () => {
    const r = inProcess();
    const c = registryClient(r.transport);
    const answers = await Promise.all([1, 2, 3].map((i) => c.starterProject('pad-like', named(exampleDoc(), `tab ${String(i)}`), 'Starting point')));
    expect(answers.filter((a) => a.made)).toHaveLength(1);
    expect(new Set(answers.map((a) => a.project.project))).toEqual(new Set(['p1']));
    expect((await c.listProjects()).map((p) => p.project)).toEqual(['p1']);
  });
});

/* ───────── the old storage ───────── */

const sample = exampleDoc();
const a1 = named(sample, 'a1');
const a2 = named(sample, 'a2');
const b1 = named(sample, 'b1');
/** Two projects as the old app left them: p1 open with a draft, p2 in its slot. */
const oldBrowser = () => ({
  [LEGACY.projects]: { current: 'p1', items: [{ id: 'p1', name: 'Alpha', updatedAt: 1000 }, { id: 'p2', name: 'Beta', updatedAt: 2000 }] },
  [LEGACY.doc]: a2,
  [LEGACY.draft]: { doc: named(sample, 'a-draft'), since: 3000 },
  [LEGACY.history('p1')]: [
    { id: 'x2', n: 2, at: Date.UTC(2026, 10, 2), note: 'second', doc: a2 },
    { id: 'x1', n: 1, at: Date.UTC(2026, 10, 1), note: 'Starting point', doc: a1 },
  ],
  [LEGACY.slot('p2')]: b1,
  'flowbench.theme': 'dark',
});

describe('the old storage, as import bodies (legacyPlan)', () => {
  it('keeps each version in order with its number, time and note, and the draft', () => {
    const s = memoryStorage(oldBrowser());
    const plan = legacyPlan(s.getItem, sample);
    expect(plan.skipped).toEqual([]);
    const [p1, p2] = plan.imports;
    expect(p1!.body.versions.map((v) => [v.version, v.at, v.note])).toEqual([
      [1, '2026-11-01T00:00:00.000Z', 'Starting point'],
      [2, '2026-11-02T00:00:00.000Z', 'second'],
    ]);
    expect(p1!.body.name).toBe('Alpha');
    expect((p1!.body.draft.harness as { description?: string }).description).toBe('a-draft');
    expect(p1!.keys).toEqual([LEGACY.slot('p1'), LEGACY.history('p1'), LEGACY.doc, LEGACY.draft]);
    // A project with no history: what its slot holds is v1, at its last change.
    expect(p2!.body.versions).toEqual([{ version: 1, at: new Date(2000).toISOString(), note: 'Starting point', doc: b1 }]);
    expect(p2!.body.draft).toEqual(b1);
    // The key is a hash of what it holds: the same data, the same key; other data, another.
    expect(legacyPlan(memoryStorage(oldBrowser()).getItem, sample).imports[0]!.key).toBe(p1!.key);
    const changed = oldBrowser();
    changed[LEGACY.draft] = { doc: named(sample, 'other'), since: 1 };
    expect(legacyPlan(memoryStorage(changed).getItem, sample).imports[0]!.key).not.toBe(p1!.key);
  });

  it('a browser from before projects held one file: project p1', () => {
    const plan = legacyPlan(memoryStorage({ [LEGACY.doc]: a1 }).getItem, sample);
    expect(plan.imports.map((i) => [i.project, i.body.versions.length])).toEqual([['p1', 1]]);
  });

  it('does not import the untouched sample a fresh browser made; its keys just go', () => {
    const s = memoryStorage({ [LEGACY.projects]: { current: 'p1', items: [{ id: 'p1', name: 'pad-like', updatedAt: 1 }], fresh: true }, [LEGACY.doc]: sample });
    expect(legacyPlan(s.getItem, sample)).toEqual({ imports: [], skipped: [], drop: [LEGACY.projects, LEGACY.doc] });
    expect(legacyPlan(memoryStorage({}).getItem, sample)).toEqual({ imports: [], skipped: [], drop: [] });
  });

  it('names what it cannot import (an id the Registry does not accept), and keeps it', () => {
    const s = memoryStorage({ [LEGACY.projects]: { current: 'p1', items: [{ id: 'p1', name: 'A' }, { id: 'Bad Id', name: 'B' }] }, [LEGACY.doc]: a1, [LEGACY.slot('Bad Id')]: b1 });
    const plan = legacyPlan(s.getItem, sample);
    expect(plan.imports.map((i) => i.project)).toEqual(['p1']);
    expect(plan.skipped[0]!.project).toBe('Bad Id');
  });

  it('after a partial import, keeps the list of what is left', () => {
    const s = memoryStorage(oldBrowser());
    const plan = legacyPlan(s.getItem, sample);
    const after = afterImport(s.getItem, plan, ['p1']);
    expect(after.remove).toEqual([LEGACY.history('p1'), LEGACY.doc, LEGACY.draft]);
    expect(JSON.parse(after.set![1]).items.map((p: { id: string }) => p.id)).toEqual(['p2']);
    expect(afterImport(s.getItem, plan, ['p1', 'p2']).remove).toEqual([LEGACY.history('p1'), LEGACY.doc, LEGACY.draft, LEGACY.slot('p2'), LEGACY.projects]);
  });
});

describe('the one-time import (importLegacy)', () => {
  it('imports every project, then removes the old keys; the same data again is answered, not repeated', async () => {
    const r = inProcess();
    const c = registryClient(r.transport);
    const s = memoryStorage(oldBrowser());
    expect(await importLegacy(c, s, sample)).toEqual({ imported: expect.arrayContaining(['p1', 'p2']) as unknown, failed: [] });
    expect([...s.mem.keys()]).toEqual(['flowbench.theme']);
    expect((await c.listVersions('p1')).map((v) => [v.version, v.note])).toEqual([
      [2, 'second'],
      [1, 'Starting point'],
    ]);
    const d = await c.getDraft('p1');
    expect((d.doc.harness as { description?: string }).description).toBe('a-draft');
    const before = await c.getProject('p1');
    // The keys come back (a restored profile): answered with the first answer, nothing done twice.
    const again = memoryStorage(oldBrowser());
    expect((await importLegacy(c, again, sample)).imported.sort()).toEqual(['p1', 'p2']);
    expect(await c.getProject('p1')).toEqual(before);
    expect([...again.mem.keys()]).toEqual(['flowbench.theme']);
  });

  it('reports a project whose id is taken, never overwrites it, and keeps it in this browser', async () => {
    const r = inProcess();
    const c = registryClient(r.transport);
    await c.createProject('p2', 'Someone else', named(sample, 'theirs'), 'Starting point');
    const s = memoryStorage(oldBrowser());
    const report = await importLegacy(c, s, sample);
    expect(report.imported).toEqual(['p1']);
    expect(report.failed).toEqual([{ project: 'p2', why: expect.stringMatching(/taken/) as unknown }]);
    expect(((await c.getDraft('p2')).doc.harness as { description?: string }).description).toBe('theirs');
    expect(s.mem.has(LEGACY.slot('p2'))).toBe(true);
    expect(s.mem.has(LEGACY.history('p1'))).toBe(false);
    expect(JSON.parse(s.mem.get(LEGACY.projects)!).items).toEqual([{ id: 'p2', name: 'Beta', updatedAt: 2000 }]);
  });

  it('removes nothing when the Registry can\'t be reached', async () => {
    const r = inProcess();
    r.down(true);
    const s = memoryStorage(oldBrowser());
    await expect(importLegacy(registryClient(r.transport), s, sample)).rejects.toThrow(/can't be reached/);
    expect(s.mem.size).toBe(Object.keys(oldBrowser()).length);
  });
});
