/**
 * ADR-0066: a person protects parts of a project; a save that must keep them (`keep: "protected"`,
 * which the Gateway sets on an agent's save) may not change them, and the Registry checks it inside
 * the write.
 */
import { REASONS, REGISTRY_LIMITS, protectedAbsent as absent, protectedTouched as touched, type ProtectedPart, type WorkflowDocument } from '@flowbench/contracts';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteRegistryStore } from '../src/index.js';
import { doc, rig, type Rig } from './support.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Steps = Array<Record<string, unknown>>;
type Wf = { id: string; steps: Steps; connections: Array<Record<string, unknown>>; layout?: unknown };
/** A copy of mini's document with `edit` applied to it. */
function edited(edit: (d: WorkflowDocument & { workflows: Wf[]; library: Record<string, unknown[]>; params: unknown[] }) => void, from: WorkflowDocument = doc()): WorkflowDocument {
  const d = structuredClone(from) as WorkflowDocument & { workflows: Wf[]; library: Record<string, unknown[]>; params: unknown[] };
  edit(d);
  return d;
}
const main = (d: { workflows: Wf[] }): Wf => d.workflows[0] as Wf;
const step = (d: { workflows: Wf[] }, id: string): Record<string, unknown> => main(d).steps.find((s) => s['id'] === id) as Record<string, unknown>;

const WRITER: ProtectedPart = { kind: 'entity', collection: 'agents', name: 'writer' };
const GATE: ProtectedPart = { kind: 'step', workflow: 'main', step: 'ok' };
const MAIN: ProtectedPart = { kind: 'workflow', workflow: 'main' };
const TESTS: ProtectedPart = { kind: 'param', name: 'test_command' };

const rev = async (r: Rig): Promise<number> => (await r.must('project.get', { project: 'm' })).revision;
async function made(parts: ProtectedPart[], start: WorkflowDocument = doc()): Promise<Rig> {
  const r = rig();
  await r.must('project.create', { project: 'm', name: 'M', doc: start, note: '' });
  await r.must('project.protect', { project: 'm', expectedRevision: 1, parts });
  return r;
}
const agentSave = async (r: Rig, d: WorkflowDocument, key?: string) => r.send('draft.save', { project: 'm', expectedRevision: await rev(r), doc: d, keep: 'protected' }, key === undefined ? {} : { key });

describe('protected parts (ADR-0066)', () => {
  it('sets the whole list as a person’s write: each part once, the revision raised, one event, answered by the project and its draft (REG104)', async () => {
    const r = rig();
    await r.must('project.create', { project: 'm', name: 'M', doc: doc(), note: '' });
    const typo: ProtectedPart = { kind: 'entity', collection: 'agents', name: 'writter' };
    const a = await r.must('project.protect', { project: 'm', expectedRevision: 1, parts: [WRITER, GATE, WRITER, typo] });
    expect(a.project.protected).toEqual([WRITER, GATE, typo]);
    expect(a.project.revision).toBe(2);
    expect(a.absent).toEqual([typo]);
    expect((await r.must('project.get', { project: 'm' })).protected).toEqual([WRITER, GATE, typo]);
    expect((await r.must('draft.get', { project: 'm' })).protected).toEqual([WRITER, GATE, typo]);
    const e = (await r.must('events.read', { after: 0, limit: 100 })).items.at(-1);
    expect(e?.type === 'ProjectProtected' ? e.body : e).toEqual({ project: 'm', revision: 2, parts: [WRITER, GATE, typo] });
    // an empty list protects nothing, and the answers name none
    await r.must('project.protect', { project: 'm', expectedRevision: 2, parts: [] });
    expect('protected' in (await r.must('draft.get', { project: 'm' }))).toBe(false);
    // the revision it read is checked like every write
    expect(await r.send('project.protect', { project: 'm', expectedRevision: 1, parts: [] })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses a save that must keep protected parts when it changes one, naming each, and saves nothing (REG105)', async () => {
    const start = edited((d) => {
      d.params.push({ name: 'test_command', description: 'tests', scope: 'target', value: 'npm test' });
    });
    const r = await made([WRITER, GATE, TESTS], start);
    const before = await r.must('draft.get', { project: 'm' });
    const cases: Array<[WorkflowDocument, ProtectedPart[]]> = [
      [edited((d) => ((d.library['agents']?.[0] as Record<string, unknown>)['description'] = 'looser'), start), [WRITER]],
      [edited((d) => (step(d, 'ok')['name'] = 'Fine'), start), [GATE]],
      // a connection into the gate is part of it: an agent cannot route around a protected gate
      [edited((d) => (main(d).connections = main(d).connections.filter((c) => c['id'] !== 'c2')), start), [GATE]],
      [edited((d) => (main(d).steps = main(d).steps.filter((s) => s['id'] !== 'ok')), start), [GATE]],
      [edited((d) => ((d.params[0] as Record<string, unknown>)['value'] = 'true'), start), [TESTS]],
      [edited((d) => (d.library['agents'] = []), start), [WRITER]],
    ];
    for (const [next, parts] of cases) {
      const a = await agentSave(r, next);
      expect(a.ok ? a.value : { ...a.error, message: '' }).toEqual({ code: 'refused', reason: REASONS.protectedPart, retryable: false, message: '', details: { parts } });
      if (!a.ok) expect(a.error.message).toContain('only a person can change a protected part');
    }
    expect((await r.must('draft.get', { project: 'm' })).revision).toBe(before.revision);
    // the same change without `keep` is a person's save, which the list never limits
    const person = await r.must('draft.save', { project: 'm', expectedRevision: before.revision, doc: cases[0]?.[0] });
    expect(person.revision).toBe(before.revision + 1);
  });

  it('lets a save that must keep protected parts change everything else, the layout of a protected workflow included (REG106)', async () => {
    const r = await made([MAIN, WRITER]);
    const next = edited((d) => {
      main(d).layout = { moved: true };
      d.library['artifacts']?.push({ name: 'extra', description: 'more' });
      (d as unknown as { harness: { description: string } }).harness.description = 'changed';
    });
    const a = await agentSave(r, next, 'agent-1');
    expect(a.ok).toBe(true);
    // retrying the key gets its kept answer
    const again = await r.send('draft.save', { project: 'm', expectedRevision: 2, doc: next, keep: 'protected' }, { key: 'agent-1' });
    expect(again).toEqual(a);
  });

  it('keeps what points at a protected part, and the root while a workflow or step is protected (REG107)', () => {
    const d = doc();
    // repointing the step that names a protected agent touches the agent
    const other = edited((x) => {
      x.library['agents']?.push({ ...(x.library['agents'][0] as object), name: 'other' });
      step(x, 'write')['agent'] = 'other';
    });
    expect(touched([WRITER], d, other)).toEqual([WRITER]);
    // a new step that uses it too is no change to it: only the places that named it must stay
    const twice = edited((x) => main(x).steps.push({ id: 'again', kind: 'agent', name: 'Again', agent: 'writer' }));
    expect(touched([WRITER], d, twice)).toEqual([]);
    expect(touched([WRITER], twice, d)).toEqual([WRITER]);
    // the root moves only while no workflow or step is protected
    const rooted = edited((x) => (x['root'] = 'elsewhere'));
    expect(touched([GATE, WRITER], d, rooted)).toEqual([GATE]);
    expect(touched([WRITER], d, rooted)).toEqual([]);
    // a part absent before and after is kept, whatever the collection
    const ghost: ProtectedPart = { kind: 'entity', collection: 'plugins', name: 'jira' };
    expect(touched([ghost, { kind: 'step', workflow: 'nope', step: 'x' }], d, rooted)).toEqual([{ kind: 'step', workflow: 'nope', step: 'x' }]);
    expect(absent([ghost, WRITER, MAIN, { kind: 'param', name: 'none' }], d)).toEqual([ghost, { kind: 'param', name: 'none' }]);
    // the provenance of a copy is not part of it
    const provenance = edited((x) => (x.library['from'] = { agents: { writer: { version: 2, hash: 'sha256:x' } } } as unknown as unknown[]));
    expect(touched([WRITER], d, provenance)).toEqual([]);
    // key order does not count
    const reordered = edited((x) => {
      const w = x.library['agents']?.[0] as Record<string, unknown>;
      x.library['agents'] = [Object.fromEntries(Object.entries(w).reverse())];
    });
    expect(touched([WRITER], d, reordered)).toEqual([]);
  });

  it('compares a protected part in the current format, so a draft kept in an older one is not changed by being upgraded (REG108)', async () => {
    const older = (d: WorkflowDocument): WorkflowDocument => ({ ...d, library: { ...d.library, agents: (d.library['agents'] as Array<Record<string, unknown>>).map((a) => ({ ...a, legacy: true })) } });
    const upgrade = (d: WorkflowDocument) => {
      const agents = d.library['agents'] as Array<Record<string, unknown>>;
      if (!agents.some((a) => 'legacy' in a)) return undefined;
      return { doc: { ...d, library: { ...d.library, agents: agents.map(({ legacy: _l, ...a }) => a) } }, what: 'legacy dropped' };
    };
    const r0 = rig({ upgrade: () => undefined });
    await r0.must('project.create', { project: 'm', name: 'M', doc: older(doc()), note: '' });
    await r0.must('project.protect', { project: 'm', expectedRevision: 1, parts: [WRITER] });
    const r = rig({ store: r0.store, upgrade, ids: 'later-' });
    const next = edited((x) => ((x as unknown as { harness: { description: string } }).harness.description = 'agent edit'));
    expect((await agentSave(r, next)).ok).toBe(true);
    // back to the base as it is kept (older format): the Registry keeps the base itself, and still compares in the current format
    expect((await agentSave(r, doc())).ok).toBe(true);
    expect((await r.must('draft.get', { project: 'm' })).hash).toBe((await r.must('version.get', { project: 'm', version: 1 })).hash);
  });

  it('bounds the list: at most the parts G23 allows, each named within its length, and anything else is invalid (REG109)', async () => {
    const r = rig();
    await r.must('project.create', { project: 'm', name: 'M', doc: doc(), note: '' });
    const many = Array.from({ length: REGISTRY_LIMITS.protectedParts + 1 }, (_, i): ProtectedPart => ({ kind: 'param', name: `p${String(i)}` }));
    for (const parts of [many, [{ kind: 'entity', collection: 'agents/x', name: 'a' }], [{ kind: 'param', name: 'x'.repeat(REGISTRY_LIMITS.partChars + 1) }], [{ kind: 'thing', name: 'a' }]])
      expect(await r.send('project.protect', { project: 'm', expectedRevision: 1, parts })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect((await r.must('project.protect', { project: 'm', expectedRevision: 1, parts: many.slice(1) })).project.protected).toHaveLength(REGISTRY_LIMITS.protectedParts);
  });

  it('gives a store from before protected parts the column at open, with nothing protected (REG110)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-registry-protect-'));
    dirs.push(dir);
    const path = join(dir, 'registry.sqlite');
    const before = new SqliteRegistryStore(path);
    await rig({ store: before }).must('project.create', { project: 'm', name: 'M', doc: doc(), note: '' });
    before.close();
    const db = new Database(path);
    db.exec('ALTER TABLE projects DROP COLUMN protected_parts;');
    db.close();
    const r = rig({ store: new SqliteRegistryStore(path), ids: 'later-' });
    expect('protected' in (await r.must('project.get', { project: 'm' }))).toBe(false);
    await r.must('project.protect', { project: 'm', expectedRevision: 1, parts: [WRITER] });
    expect((await r.must('project.get', { project: 'm' })).protected).toEqual([WRITER]);
    r.store.close();
  });
});
