/**
 * ADR-0067, the edges: what the store answers for a proposal write that cannot be done, and what the
 * Registry makes of each answer, with the bounds a test cannot reach by filling a project.
 */
import { REGISTRY_LIMITS, type RegistryEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SqliteRegistryStore, type RegistryStore } from '../src/index.js';
import type { ProposalOutcome, ProposalWrite } from '../src/store.js';
import { changed, doc, rig, type Rig } from './support.js';

const AT = '2026-12-24T00:00:00.000Z';
const SINCE = '2026-12-01T00:00:00.000Z';
const has = (t: string): unknown => expect.stringContaining(t);
const refusal = <T>(x: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }) => (x.ok ? x.value : x.error);
const noEvent = (): Omit<RegistryEvent, 'seq'> => {
  throw new Error('no event is written');
};

async function made(store?: RegistryStore): Promise<Rig> {
  const r = rig(store === undefined ? {} : { store });
  await r.must('project.create', { project: 'm', name: 'M', doc: doc(), note: '' });
  return r;
}
const row = (revision: number) => ({ project: 'm', proposal: 'a', revision, basedOn: 1, branch: 'main', hash: 'sha256:x', by: 'p', openedAt: AT, savedAt: AT });
const write = (over: Partial<ProposalWrite>): ProposalWrite => ({ key: `k-${String(Math.random())}`, requestHash: 'h', answer: { ok: 1 }, at: AT, since: SINCE, project: 'm', proposal: 'a', expected: 1, row: row(2), event: noEvent as ProposalWrite['event'], ...over });

describe('proposal writes the store refuses (ADR-0067)', () => {
  it('answers gone, stale, taken and a replay inside the write, and refuses a new proposal with no document', async () => {
    const r = await made();
    const s = r.store;
    expect(await s.writeProposal(write({ project: 'none' }))).toEqual({ kind: 'gone' });
    expect(await s.writeProposal(write({}))).toEqual({ kind: 'stale' });
    await expect(s.writeProposal(write({ expected: 'new', row: row(1) }))).rejects.toThrow('must come with its document');
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 1 }, { key: 'open-a' });
    expect(await s.writeProposal(write({ expected: 'new', row: row(1), text: '{}' }))).toEqual({ kind: 'taken' });
    expect(await s.writeProposal(write({ expected: 5 }))).toEqual({ kind: 'stale', revision: 1 });
    expect(await s.writeProposal(write({ key: 'open-a' }))).toMatchObject({ kind: 'replay' });
    // a publish whose proposal moved writes nothing
    const p = await r.must('project.get', { project: 'm' });
    const before = await s.head();
    const project = await s.project('m');
    if (project === undefined) throw new Error('m is live');
    const w = await s.write({ key: 'pub', requestHash: 'h', answer: {}, at: AT, since: SINCE, expected: p.revision, project: { ...project, revision: p.revision + 1 }, versions: [], closeProposal: { proposal: 'a', expected: 9 }, event: {} as never });
    expect(w).toEqual({ kind: 'proposalMoved' });
    expect(await s.head()).toBe(before);
  });
});

/** A store that answers proposal writes with `out`, and may claim more branches or versions than a test can make. */
function shaped(o: { out?: ProposalOutcome; branches?: number; latest?: number }): RegistryStore {
  const inner = new SqliteRegistryStore(':memory:');
  return Object.assign(Object.create(inner) as SqliteRegistryStore, {
    writeProposal: (w: ProposalWrite) => (o.out === undefined ? inner.writeProposal(w) : Promise.resolve(o.out)),
    branches: async (project: string) => (o.branches === undefined ? inner.branches(project) : Array.from({ length: o.branches }, (_, i) => ({ branch: `b${String(i)}`, head: 1 }))),
    project: async (project: string) => {
      const p = await inner.project(project);
      return p === undefined || o.latest === undefined ? p : { ...p, latest: o.latest };
    },
    write: (...a: Parameters<RegistryStore['write']>) => inner.write(...a),
  });
}

describe('what the Registry makes of each answer (ADR-0067)', () => {
  it('words every refusal of a proposal write plainly', async () => {
    const cases: Array<[ProposalOutcome, unknown]> = [
      [{ kind: 'gone' }, { code: 'not_found', message: has('no live project m') }],
      [{ kind: 'stale' }, { code: 'not_found', message: has('published or closed meanwhile') }],
      [{ kind: 'stale', revision: 4 }, { code: 'conflict', message: has('it is now at 4') }],
      [{ kind: 'protectedMoved' }, { code: 'conflict', message: has('protected parts of m changed') }],
      [{ kind: 'replay', recalled: { requestHash: 'other', answer: {} } }, { code: 'refused', message: has('was used for a different request') }],
    ];
    for (const [out, want] of cases) {
      const r = await made(shaped({ out }));
      expect(refusal(await r.send('proposal.open', { project: 'm', proposal: 'a', version: 1 }))).toMatchObject(want as object);
    }
  });

  it('refuses a new branch past G22 at open and at publish, and a publish past the versions bound', async () => {
    const full = await made(shaped({ branches: REGISTRY_LIMITS.branches }));
    expect(refusal(await full.send('proposal.open', { project: 'm', proposal: 'a', version: 1, branch: 'fresh' }))).toMatchObject({ code: 'refused', message: has('branches, the most a project may hold') });
    // reserved while there was room, then the project filled up
    const later = shaped({});
    const r = await made(later);
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 1, branch: 'fresh' });
    await r.must('proposal.save', { project: 'm', proposal: 'a', expectedRevision: 1, doc: changed(doc(), 'idea') });
    const filled = Object.assign(Object.create(later) as RegistryStore, { branches: () => Promise.resolve(Array.from({ length: REGISTRY_LIMITS.branches }, (_, i) => ({ branch: `b${String(i)}`, head: 1 }))) });
    const r2 = rig({ store: filled, ids: 'y-' });
    const rev = (await r2.must('project.get', { project: 'm' })).revision;
    expect(refusal(await r2.send('proposal.publish', { project: 'm', proposal: 'a', expectedRevision: 2, projectRevision: rev, note: '' }))).toMatchObject({ code: 'refused', message: has('so fresh cannot start') });
    const many = Object.assign(Object.create(later) as RegistryStore, { project: async (p: string) => {
      const was = await later.project(p);
      return was === undefined ? undefined : { ...was, latest: REGISTRY_LIMITS.versions };
    } });
    const r3 = rig({ store: many, ids: 'z-' });
    expect(refusal(await r3.send('proposal.publish', { project: 'm', proposal: 'a', expectedRevision: 2, projectRevision: rev, note: '' }))).toMatchObject({ code: 'refused', message: has('versions, the most a project may hold') });
    // a stale proposal revision at publish is a conflict before anything else
    expect(refusal(await r.send('proposal.publish', { project: 'm', proposal: 'a', expectedRevision: 1, projectRevision: rev, note: '' }))).toMatchObject({ code: 'conflict' });
  });
});
