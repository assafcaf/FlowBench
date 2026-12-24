/**
 * ADR-0067: a project holds proposals beside its draft. Each has its own revision, so authors never
 * refuse each other; each is published on its own, onto its branch, and closed with it.
 */
import { REASONS, REGISTRY_LIMITS, type WorkflowDocument } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { changed, doc, rig, type Rig } from './support.js';

const rev = async (r: Rig): Promise<number> => (await r.must('project.get', { project: 'm' })).revision;
async function save(r: Rig, text: string): Promise<void> {
  await r.must('draft.save', { project: 'm', expectedRevision: await rev(r), doc: changed(doc(), text) });
}
async function publish(r: Rig): Promise<number> {
  return (await r.must('version.publish', { project: 'm', expectedRevision: await rev(r), note: '' })).version;
}
/** A project `m`: v1 and v2 on main. */
async function two(r: Rig = rig()): Promise<Rig> {
  await r.must('project.create', { project: 'm', name: 'M', doc: doc(), note: 'first' });
  await save(r, 'two');
  await publish(r);
  return r;
}
const open = (r: Rig, proposal: string, version: number, more: Record<string, unknown> = {}) => r.send('proposal.open', { project: 'm', proposal, version, ...more });
const propSave = (r: Rig, proposal: string, expectedRevision: number, d: WorkflowDocument, more: Record<string, unknown> = {}) => r.send('proposal.save', { project: 'm', proposal, expectedRevision, doc: d, ...more });
const lastEvent = async (r: Rig) => (await r.must('events.read', { after: 0, limit: 100 })).items.at(-1);
/** A matcher for text holding `t` (typed, so the objects it sits in stay typed). */
const has = (t: string): unknown => expect.stringContaining(t);
const refusal = <T>(x: { ok: true; value: T } | { ok: false; error: { code: string; message: string; reason?: string } }) => (x.ok ? x.value : x.error);

describe('proposals (ADR-0067)', () => {
  it('opens a proposal from a branch’s head with its own revision, leaving the project’s revision where it was (REG111)', async () => {
    const r = await two();
    const before = await rev(r);
    const a = await r.must('proposal.open', { project: 'm', proposal: 'tighter', version: 2 }, { person: 'dana' });
    expect(a).toMatchObject({ project: 'm', proposal: 'tighter', revision: 1, basedOn: 2, branch: 'main', by: 'dana' });
    expect('via' in a).toBe(false);
    expect(await rev(r)).toBe(before);
    expect(await lastEvent(r)).toMatchObject({ type: 'ProposalOpened', body: { project: 'm', revision: before, proposal: 'tighter', proposalRevision: 1, version: 2, branch: 'main' } });
    expect((await r.must('proposal.list', { project: 'm' })).items).toEqual([a]);
    const got = await r.must('proposal.get', { project: 'm', proposal: 'tighter' });
    expect(got.doc).toEqual(changed(doc(), 'two'));
    // a name in use, an older version of its own branch, an existing branch away from its head, a version that is not there
    expect(refusal(await open(r, 'tighter', 2))).toMatchObject({ code: 'refused', message: has('already has an open proposal tighter') });
    expect(refusal(await open(r, 'old', 1))).toMatchObject({ code: 'refused', message: has('Name a new branch') });
    expect(refusal(await open(r, 'old', 1, { branch: 'main' }))).toMatchObject({ code: 'refused', message: has('main is at v2') });
    expect(refusal(await open(r, 'far', 9))).toMatchObject({ code: 'not_found' });
    // a new branch from any version
    expect(refusal(await open(r, 'old', 1, { branch: 'retry' }))).toMatchObject({ basedOn: 1, branch: 'retry' });
    expect(refusal(await r.send('proposal.get', { project: 'm', proposal: 'none' }))).toMatchObject({ code: 'not_found' });
    expect(refusal(await r.send('proposal.list', { project: 'gone' }))).toMatchObject({ code: 'not_found' });
  });

  it('saves a proposal from its own revision: the draft and other proposals never refuse it, nor it them (REG112)', async () => {
    const r = await two();
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 2 });
    await r.must('proposal.open', { project: 'm', proposal: 'b', version: 2 });
    const project = await rev(r);
    const a = await r.must('proposal.save', { project: 'm', proposal: 'a', expectedRevision: 1, doc: changed(doc(), 'idea a') });
    // the draft and the other proposal save meanwhile, from the revisions they read
    await r.must('draft.save', { project: 'm', expectedRevision: project, doc: changed(doc(), 'draft work') });
    const b = await r.must('proposal.save', { project: 'm', proposal: 'b', expectedRevision: 1, doc: changed(doc(), 'idea b') });
    expect([a.revision, b.revision, await rev(r)]).toEqual([2, 2, project + 1]);
    expect(await lastEvent(r)).toMatchObject({ type: 'ProposalSaved', body: { revision: project + 1, proposal: 'b', proposalRevision: 2, hash: b.hash } });
    // a stale proposal revision is a conflict naming where it is; nothing is overwritten
    expect(refusal(await propSave(r, 'a', 1, changed(doc(), 'late')))).toMatchObject({ code: 'conflict', message: has('it is now at 2') });
    // a save that changes nothing writes nothing; a retried key gets its kept answer
    const same = await propSave(r, 'a', 2, changed(doc(), 'idea a'));
    expect(refusal(same)).toEqual(a);
    const k1 = await propSave(r, 'a', 2, changed(doc(), 'idea a2'), {});
    expect(k1.ok).toBe(true);
    const again = await r.send('proposal.save', { project: 'm', proposal: 'a', expectedRevision: 2, doc: changed(doc(), 'idea a3') }, { key: 'twice' });
    expect(await r.send('proposal.save', { project: 'm', proposal: 'a', expectedRevision: 2, doc: changed(doc(), 'idea a3') }, { key: 'twice' })).toEqual(again);
    expect(refusal(await propSave(r, 'nope', 1, doc()))).toMatchObject({ code: 'not_found' });
  });

  it('publishes a proposal as the next version on its branch, with its parent, and closes it in the same write (REG113)', async () => {
    const r = await two();
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 2 });
    await r.must('proposal.open', { project: 'm', proposal: 'b', version: 2 });
    await r.must('proposal.save', { project: 'm', proposal: 'a', expectedRevision: 1, doc: changed(doc(), 'idea a') });
    await r.must('proposal.save', { project: 'm', proposal: 'b', expectedRevision: 1, doc: changed(doc(), 'idea b') });
    const draft = await r.must('draft.get', { project: 'm' });
    // a stale project revision is a conflict; nothing is published
    expect(refusal(await r.send('proposal.publish', { project: 'm', proposal: 'a', expectedRevision: 2, projectRevision: draft.revision - 1, note: 'a' }))).toMatchObject({ code: 'conflict' });
    const v = await r.must('proposal.publish', { project: 'm', proposal: 'a', expectedRevision: 2, projectRevision: draft.revision, note: 'a' });
    expect([v.version, v.parent, v.branch]).toEqual([3, 2, 'main']);
    expect(await lastEvent(r)).toMatchObject({ type: 'VersionPublished', body: { version: 3, parent: 2, branch: 'main', proposal: 'a', revision: draft.revision + 1 } });
    expect((await r.must('proposal.list', { project: 'm' })).items.map((p) => p.proposal)).toEqual(['b']);
    // the draft is untouched
    expect(await r.must('draft.get', { project: 'm' })).toMatchObject({ hash: draft.hash, basedOn: draft.basedOn });
    // the other proposal from v2 cannot land on main any more: the head moved
    expect(refusal(await r.send('proposal.publish', { project: 'm', proposal: 'b', expectedRevision: 2, projectRevision: await rev(r), note: '' }))).toMatchObject({ code: 'refused', message: has('main moved on to v3') });
    // a proposal that holds its parent has nothing to publish
    await r.must('proposal.open', { project: 'm', proposal: 'same', version: 3 });
    expect(refusal(await r.send('proposal.publish', { project: 'm', proposal: 'same', expectedRevision: 1, projectRevision: await rev(r), note: '' }))).toMatchObject({ code: 'refused', message: has('holds v3, the version it started from') });
    // a proposal on a new branch publishes there
    await r.must('proposal.open', { project: 'm', proposal: 'side', version: 1, branch: 'side' });
    await r.must('proposal.save', { project: 'm', proposal: 'side', expectedRevision: 1, doc: changed(doc(), 'side idea') });
    const s = await r.must('proposal.publish', { project: 'm', proposal: 'side', expectedRevision: 2, projectRevision: await rev(r), note: '' });
    expect([s.version, s.parent, s.branch]).toEqual([4, 1, 'side']);
  });

  it('refuses to publish a proposal that holds its parent kept in an older format, opened or saved back to it (REG118)', async () => {
    const older = (d: WorkflowDocument): WorkflowDocument => ({ ...d, harness: { ...d.harness, legacy: true } });
    const upgrade = (d: WorkflowDocument) => {
      if (!('legacy' in d.harness)) return undefined;
      const { legacy: _dropped, ...harness } = d.harness;
      return { doc: { ...d, harness }, what: 'legacy dropped' };
    };
    const r0 = rig({ upgrade: () => undefined });
    await r0.must('project.create', { project: 'm', name: 'M', doc: older(doc()), note: '' });
    const r = rig({ store: r0.store, upgrade, ids: 'later-' });
    await r.must('proposal.open', { project: 'm', proposal: 'same', version: 1 });
    const publishIt = async (rev_: number) => refusal(await r.send('proposal.publish', { project: 'm', proposal: 'same', expectedRevision: rev_, projectRevision: await rev(r), note: '' }));
    expect(await publishIt(1)).toMatchObject({ code: 'refused', message: has('holds v1, the version it started from') });
    // saved back to its parent, in the current format: still nothing to publish
    await r.must('proposal.save', { project: 'm', proposal: 'same', expectedRevision: 1, doc: changed(doc(), 'a change') });
    await r.must('proposal.save', { project: 'm', proposal: 'same', expectedRevision: 2, doc: doc() });
    expect(await publishIt(3)).toMatchObject({ code: 'refused', message: has('holds v1, the version it started from') });
  });

  it('closes a proposal without publishing it, and then it is gone (REG114)', async () => {
    const r = await two();
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 2 });
    const project = await rev(r);
    expect(refusal(await r.send('proposal.close', { project: 'm', proposal: 'a', expectedRevision: 2 }))).toMatchObject({ code: 'conflict' });
    expect(await r.must('proposal.close', { project: 'm', proposal: 'a', expectedRevision: 1 })).toEqual({ project: 'm', proposal: 'a' });
    expect(await lastEvent(r)).toMatchObject({ type: 'ProposalClosed', body: { revision: project, proposal: 'a', proposalRevision: 2 } });
    expect((await r.must('proposal.list', { project: 'm' })).items).toEqual([]);
    expect(refusal(await r.send('proposal.close', { project: 'm', proposal: 'a', expectedRevision: 1 }))).toMatchObject({ code: 'not_found' });
    // its name may be used again
    expect((await open(r, 'a', 2)).ok).toBe(true);
  });

  it('bounds proposals, and those opened with a grant on their own, and keeps an agent out of a person’s proposal (REG115)', async () => {
    const r = await two();
    for (let i = 0; i < REGISTRY_LIMITS.grantProposals; i++) expect((await open(r, `agent-${String(i)}`, 2, { via: 'grant' })).ok).toBe(true);
    expect(refusal(await open(r, 'agent-more', 2, { via: 'grant' }))).toMatchObject({ code: 'refused', message: has('opened by agents') });
    const all: number = REGISTRY_LIMITS.proposals;
    for (let i = REGISTRY_LIMITS.grantProposals; i < all; i++) expect((await open(r, `person-${String(i)}`, 2)).ok).toBe(true);
    expect(refusal(await open(r, 'person-more', 2))).toMatchObject({ code: 'refused', message: has('20 open proposals') });
    expect((await r.must('proposal.get', { project: 'm', proposal: 'agent-0' })).via).toBe('grant');
    // an agent saves its own proposal, never a person's
    expect((await propSave(r, 'agent-0', 1, changed(doc(), 'agent idea'), { via: 'grant' })).ok).toBe(true);
    const out = await propSave(r, `person-${String(REGISTRY_LIMITS.grantProposals)}`, 1, changed(doc(), 'agent idea'), { via: 'grant' });
    expect(refusal(out)).toMatchObject({ code: 'refused', reason: REASONS.grantScope });
  });

  it('keeps the project’s protected parts in a proposal saved with keep, and checks the list inside the write (REG116)', async () => {
    const r = await two();
    await r.must('project.protect', { project: 'm', expectedRevision: await rev(r), parts: [{ kind: 'entity', collection: 'agents', name: 'writer' }] });
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 2, via: 'grant' });
    const looser = structuredClone(changed(doc(), 'two')) as WorkflowDocument & { library: { agents: Array<Record<string, unknown>> } };
    (looser.library.agents[0] as Record<string, unknown>)['description'] = 'looser';
    expect(refusal(await propSave(r, 'a', 1, looser, { keep: 'protected', via: 'grant' }))).toMatchObject({ code: 'refused', reason: REASONS.protectedPart });
    // a save that leaves the protected parts as they are goes through, compared against the list as it stands
    expect((await propSave(r, 'a', 1, changed(doc(), 'agent idea'), { keep: 'protected', via: 'grant' })).ok).toBe(true);
    // a person's save to their own proposal is not limited
    await r.must('proposal.open', { project: 'm', proposal: 'mine', version: 2 });
    expect((await propSave(r, 'mine', 1, looser)).ok).toBe(true);
    // the store refuses a save compared against a list that changed meanwhile
    const { doc: _doc, protected: _p, ...now } = await r.must('proposal.get', { project: 'm', proposal: 'a' });
    const w = await r.store.writeProposal({
      key: 'raced', requestHash: 'h', answer: {}, at: '2026-12-24T00:00:00.000Z', since: '2026-12-01T00:00:00.000Z',
      project: 'm', proposal: 'a', expected: now.revision, row: { ...now, revision: now.revision + 1 }, protectedSeen: [],
      event: () => { throw new Error('not written'); },
    });
    expect(w).toEqual({ kind: 'protectedMoved' });
  });

  it('closes a retired project’s proposals with it (REG117)', async () => {
    const r = await two();
    await r.must('proposal.open', { project: 'm', proposal: 'a', version: 2 });
    await r.must('project.delete', { project: 'm', expectedRevision: await rev(r) });
    expect(await r.store.proposals('m')).toEqual([]);
    expect(refusal(await r.send('proposal.list', { project: 'm' }))).toMatchObject({ code: 'not_found' });
    expect(refusal(await propSave(r, 'a', 1, doc()))).toMatchObject({ code: 'not_found' });
  });
});
