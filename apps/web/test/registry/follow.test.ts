/**
 * FLOW-120: a tab opened before a save elsewhere shows the save without a reload. The app is one
 * tab over the real Registry (in process); another tab or person writes through its own client,
 * and the browser's live host is a fake that hands the tab the Registry's events from the seq it
 * subscribed at, as the Gateway's `registry` topic does. One app, one Registry: the tests run in order.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { TopicFrame } from '@flowbench/gateway-client';
import { REGISTRY_TOPIC } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { createEditor, editor, installEditor } from '../../src/store/editor';
import { fromDoc, registryClient, RegistryError, type Transport } from '../../src/registry/client';
import { update } from '../../src/claude/draft';
import { followUnknown, type HashPort } from '../../src/routes';
import { href, parseLocation } from '../../src/store/route';
import * as P from '../../src/store/projects';
import { versions } from '../../src/store/versions';
import { loadResults, results, watchResults } from '../../src/store/results';
import { inProcess } from './support';

const r = inProcess();
const other = r.other();
const toast = () => editor().getState().ui.toast?.text ?? '';
const describe_ = (d: WorkflowFile) => d.harness.description;
const changed = (d: WorkflowFile, text: string): WorkflowFile => ({ ...d, harness: { ...d.harness, description: text } });

/** The browser's live host, faked: each reader gets the Registry's events after its seq when `deliver` is called. */
const readers: Array<{ topic: string; last: number; on: (f: TopicFrame) => void }> = [];
async function deliver(): Promise<void> {
  for (const reader of readers) {
    const page = await r.registry.handle({ id: 'x', type: 'events.read', v: 1, at: new Date().toISOString(), by: { client: 'gateway', person: 'test' }, body: { after: reader.last, limit: 100 } });
    if (!page.ok) throw new Error(page.error.message);
    for (const event of (page.value as { items: Array<{ seq: number }> }).items) {
      reader.last = event.seq;
      reader.on({ kind: 'event', seq: event.seq, event });
    }
  }
}
/** Everything the tab started is done: its writes and reads (the chain), and the list read. */
const settled = async (): Promise<void> => {
  await P.flushRegistry();
  await expect.poll(() => P.projects.getState().items.length).toBeGreaterThan(0);
};

let id = '';

beforeAll(async () => {
  P.setRegistryClient(registryClient(r.transport));
  // a project made before this tab opened
  id = (await other.createProject(undefined, 'Shared', changed((await import('../../src/store/persist')).exampleDoc(), 'v1'), 'first')).project;
  const { loaded, head } = await P.bootRegistry({ preferred: id });
  expect(head).toBe(1);
  const store = createEditor(loaded.doc, { draft: loaded.draft, requireDraft: true });
  installEditor(store);
  // autosave waits for flushRegistry: an edit stays unsaved until a test says otherwise
  P.syncRegistry(store, loaded, 1_000_000);
  P.followRegistry((topic, after, on) => {
    readers.push({ topic, last: after, on });
    return () => undefined;
  }, head);
  expect(readers.map((x) => [x.topic, x.last])).toEqual([[REGISTRY_TOPIC, 1]]);
});

describe('a change made elsewhere reaches an open tab (FLOW-120)', () => {
  it('a version saved in another tab shows in this one, with its versions, no reload', async () => {
    expect(describe_(editor().getState().doc)).toBe('v1');
    const d = await other.getDraft(id);
    const s = await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'v2'));
    await other.publish(id, s.revision, 'second');
    await deliver();
    await settled();
    expect(describe_(editor().getState().doc)).toBe('v2');
    expect(editor().getState().draft).toBeNull();
    expect(versions.getState().list.map((v) => [v.n, v.note])).toEqual([
      [2, 'second'],
      [1, 'first'],
    ]);
    expect(toast()).toBe('');
  });

  it("this tab's own saves are not news: nothing is read again", async () => {
    const st = editor().getState();
    st.startDraft();
    st.edit((x) => void (x.harness.description = 'mine'));
    await P.flushRegistry();
    const reads = r.sent.filter((x) => x.type === 'draft.get').length;
    await deliver();
    await settled();
    expect(r.sent.filter((x) => x.type === 'draft.get').length).toBe(reads);
    expect(describe_(editor().getState().doc)).toBe('mine');
  });

  it("another tab's draft change shows in this tab's open draft, as one undo step; the Assistant's preview after it still counts as shown", async () => {
    const d = await other.getDraft(id);
    await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'theirs'));
    await deliver();
    await settled();
    const st = editor().getState();
    expect(describe_(st.doc)).toBe('theirs');
    expect(st.draft).not.toBeNull();
    // the same change, announced by the Assistant after the Registry's event, is shown already
    expect(await P.showAssistantDraft('turn-1')).toBe(true);
    st.undo();
    expect(describe_(editor().getState().doc)).toBe('mine');
    st.redo();
    expect(describe_(editor().getState().doc)).toBe('theirs');
  });

  it('unsaved edits are kept when it changes elsewhere; Reload shows what the Registry holds', async () => {
    editor().getState().edit((x) => void (x.harness.description = 'unsaved'));
    const d = await other.getDraft(id);
    await other.saveDraft(id, d.revision, changed(fromDoc(d.doc), 'elsewhere'));
    await deliver();
    await expect.poll(toast).toContain('changed elsewhere');
    expect(describe_(editor().getState().doc)).toBe('unsaved');
    const reload = editor().getState().ui.toast?.action;
    expect(reload?.label).toBe('Reload');
    reload?.run();
    await expect.poll(() => describe_(editor().getState().doc)).toBe('elsewhere');
  });

  it('a project made, renamed or deleted elsewhere shows in the list (FLOW-121)', async () => {
    const made = (await other.createProject(undefined, 'Made elsewhere', changed(editor().getState().doc, 'x'), 'first')).project;
    await deliver();
    await expect.poll(() => P.projects.getState().items.some((p) => p.id === made)).toBe(true);
    await other.renameProject(made, 1, 'Renamed elsewhere');
    await deliver();
    await expect.poll(() => P.projects.getState().items.find((p) => p.id === made)?.name).toBe('Renamed elsewhere');
    await other.deleteProject(made, 2);
    await deliver();
    await expect.poll(() => P.projects.getState().items.some((p) => p.id === made)).toBe(false);
  });

  it('an event a newer Registry added still reads the list and the open project again', async () => {
    const reads = r.sent.filter((x) => x.type === 'project.list').length;
    const reader = readers[0];
    if (reader === undefined) throw new Error('no reader');
    reader.on({ kind: 'event', seq: reader.last + 1, event: { type: 'ProjectArchived', seq: reader.last + 1 } });
    reader.on({ kind: 'event', seq: reader.last + 2, event: 'not an event' });
    reader.on({ kind: 'link', state: 'open' });
    await expect.poll(() => r.sent.filter((x) => x.type === 'project.list').length).toBeGreaterThan(reads);
    await settled();
  });

  it('a result recorded elsewhere reads that version’s results again, and nothing of the design (ADR-0064)', async () => {
    const st = editor().getState();
    st.setUi({ toast: null });
    const n = versions.getState().list[0]?.n ?? 1;
    const unwatch = watchResults(id, n); // the version's page is open
    await loadResults(id, n);
    expect(results.getState().entries[`${id}@${String(n)}`]).toMatchObject({ state: 'ok', summary: { tasks: [] } });
    const reads = r.sent.filter((x) => x.type === 'project.get' || x.type === 'draft.get' || x.type === 'project.list').length;
    const kept = (await other.ask('result.record', { project: id, version: n, task: 'sort the list', trials: 4, successes: 3 })) as { id: number };
    await deliver();
    await expect.poll(() => results.getState().entries[`${id}@${String(n)}`]).toMatchObject({ state: 'ok', summary: { tasks: [{ task: 'sort the list', trials: 4, successes: 3 }] } });
    await other.ask('result.withdraw', { project: id, result: kept.id, reason: 'a test' });
    await deliver();
    await expect.poll(() => results.getState().entries[`${id}@${String(n)}`]).toMatchObject({ state: 'ok', summary: { tasks: [] } });
    await settled();
    expect(r.sent.filter((x) => x.type === 'project.get' || x.type === 'draft.get' || x.type === 'project.list').length).toBe(reads);
    expect(toast()).toBe('');
    unwatch();
  });
});

describe('proposals beside the draft (ADR-0067)', () => {
  it('an agent’s proposal shows on this tab with nothing of the design read again, and a person publishes or closes it while the draft stays as it is', async () => {
    await settled();
    const st = editor().getState();
    st.setUi({ toast: null });
    const was = st.doc;
    const n = versions.getState().list[0]!.n;
    const reads = () => r.sent.filter((x) => x.type === 'project.get' || x.type === 'draft.get' || x.type === 'version.list').length;
    const before = reads();
    // an agent opens and saves a proposal (the Gateway marks it via:'grant')
    await other.ask('proposal.open', { project: id, proposal: 'idea', version: n, via: 'grant' });
    await deliver();
    await expect.poll(() => P.projects.getState().proposals.map((x) => [x.proposal, x.via, x.revision])).toEqual([['idea', 'grant', 1]]);
    await other.ask('proposal.save', { project: id, proposal: 'idea', expectedRevision: 1, doc: changed(was, 'proposed') as never, via: 'grant' });
    await deliver();
    await expect.poll(() => P.projects.getState().proposals[0]?.revision).toBe(2);
    expect(reads()).toBe(before);
    const read = await P.readProposal('idea');
    expect([describe_(read.doc), read.summary.basedOn, read.summary.branch]).toEqual(['proposed', n, 'main']);
    // nothing to publish in a proposal that holds its parent
    await other.ask('proposal.open', { project: id, proposal: 'same', version: n });
    await deliver();
    await expect.poll(() => P.projects.getState().proposals.length).toBe(2);
    await expect(P.publishProposal('same', 1, '')).rejects.toThrow(/holds v\d+, the version it started from/u);
    // close: gone here and in the Registry
    await P.closeProposal('same', 1);
    expect(P.projects.getState().proposals.map((x) => x.proposal)).toEqual(['idea']);
    // publish: the next version, from the proposal's parent, on its branch; the draft is not touched
    const v = await P.publishProposal('idea', 2, 'from the idea');
    expect([v.n, v.parent, v.note, describe_(v.doc)]).toEqual([n + 1, n, 'from the idea', 'proposed']);
    expect(versions.getState().list[0]?.n).toBe(n + 1);
    expect(P.projects.getState().proposals).toEqual([]);
    expect(await other.listProposals(id)).toEqual([]);
    expect(editor().getState().doc).toBe(was);
    expect(versions.getState().from?.n).toBe(n);
    // the tab's own publish is not news, and the draft still saves from the revision it holds
    await deliver();
    await settled();
    expect(toast()).toBe('');
    st.startDraft();
    st.edit((x) => void (x.harness.description = 'after the proposal'));
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getDraft(id)).doc))).toBe('after the proposal');
    editor().getState().discardDraft();
    await P.flushRegistry();
  });

  it('a list read that answers late never replaces a newer one', async () => {
    let held: (() => void) | undefined;
    let holdNext = true;
    const slow: Transport = async (req, key) => {
      const answer = await r.transport(req, key);
      if (req.type === 'proposal.list' && holdNext) {
        holdNext = false;
        await new Promise<void>((go) => (held = go));
      }
      return answer;
    };
    P.setRegistryClient(registryClient(slow));
    try {
      const first = P.refreshProposals(); // reads no proposals, and answers late
      await expect.poll(() => held).toBeDefined();
      await other.ask('proposal.open', { project: id, proposal: 'later', version: versions.getState().list[0]!.n });
      await P.refreshProposals();
      expect(P.projects.getState().proposals.map((x) => x.proposal)).toEqual(['later']);
      held?.();
      await first;
      expect(P.projects.getState().proposals.map((x) => x.proposal)).toEqual(['later']);
      await P.closeProposal('later', 1);
      expect(P.projects.getState().proposals).toEqual([]);
    } finally {
      P.setRegistryClient(registryClient(r.transport));
    }
  });
});

describe('the editor on a proposal (ADR-0067)', () => {
  it('proposes from a version: changes save to the proposal, never the draft; Save version publishes it and the editor is back on the draft', async () => {
    await settled();
    const st = () => editor().getState();
    const draftBefore = await other.getDraft(id);
    const n = versions.getState().list[0]!.n;
    expect(await P.proposeFrom(n, 'my-idea')).toBe(true);
    expect(P.projects.getState().editing).toEqual({ proposal: 'my-idea', basedOn: n, branch: 'main' });
    expect(st().draft).not.toBeNull();
    st().edit((x) => void (x.harness.description = 'in the proposal'));
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getProposal(id, 'my-idea')).doc))).toBe('in the proposal');
    expect((await other.getDraft(id)).revision).toBe(draftBefore.revision);
    // the page's own Publish and Close are refused while it is edited here
    await expect(P.publishProposal('my-idea', 2, '')).rejects.toThrow(/You are editing proposal my-idea/u);
    await expect(P.closeProposal('my-idea', 2)).rejects.toThrow(/You are editing proposal my-idea/u);
    // Save version publishes the proposal
    st().commitDraft();
    await P.flushRegistry();
    await expect.poll(() => versions.getState().list[0]?.n).toBe(n + 1);
    expect(P.projects.getState().editing).toBeNull();
    expect(st().draft).toBeNull();
    expect(toast()).toMatch(new RegExp(`Saved v${String(n + 1)} from proposal my-idea`, 'u'));
    expect(await other.listProposals(id)).toEqual([]);
    const top = versions.getState().list[0]!;
    expect([top.parent, describe_(top.doc)]).toEqual([n, 'in the proposal']);
    await deliver();
    await settled();
  });

  it('Back to the draft keeps the proposal as it stood; an agent’s save meanwhile is said, and a change of the person’s then is refused and shown as the Registry holds it', async () => {
    const st = () => editor().getState();
    const n = versions.getState().list[0]!.n;
    expect(await P.proposeFrom(n, 'second')).toBe(true);
    st().edit((x) => void (x.harness.description = 'kept for later'));
    st().discardDraft(); // Back to the draft
    await P.flushRegistry();
    expect(P.projects.getState().editing).toBeNull();
    expect(describe_(fromDoc((await other.getProposal(id, 'second')).doc))).toBe('kept for later');
    expect(toast()).toMatch(/Proposal second is kept/u);
    // back in it: an agent saves meanwhile
    expect(await P.editProposal('second')).toBe(true);
    expect(describe_(st().doc)).toBe('kept for later');
    const now = await other.getProposal(id, 'second');
    await other.saveProposal(id, 'second', now.revision, { ...fromDoc(now.doc), harness: { ...fromDoc(now.doc).harness, description: 'the agent' } });
    await deliver();
    await P.flushRegistry();
    expect(toast()).toMatch(/Proposal second was changed elsewhere/u);
    st().edit((x) => void (x.harness.description = 'mine'));
    await P.flushRegistry();
    await expect.poll(() => describe_(st().doc)).toBe('the agent');
    expect(toast()).toMatch(/proposal second changed somewhere else/u);
    expect(P.projects.getState().editing?.proposal).toBe('second');
    // the project's draft is never touched; the Assistant's draft change is not shown over the proposal
    expect(await P.showAssistantDraft('turn-x')).toBe(false);
    st().discardDraft();
    await P.flushRegistry();
    expect(P.projects.getState().editing).toBeNull();
    await P.closeProposal('second', (await other.getProposal(id, 'second')).revision);
  });

  it('a leave that fails stays in the proposal, and Edit afterwards never writes the version over it', async () => {
    const st = () => editor().getState();
    const n = versions.getState().list[0]!.n;
    expect(await P.proposeFrom(n, 'flaky')).toBe(true);
    st().edit((x) => void (x.harness.description = 'flaky work'));
    await P.flushRegistry();
    let fail = true;
    const down: Transport = async (req, key) => {
      if (req.type === 'proposal.save' && fail) {
        fail = false;
        throw new RegistryError({ code: 'unavailable', message: 'The Registry can’t be reached.', retryable: true }, true);
      }
      return r.transport(req, key);
    };
    P.setRegistryClient(registryClient(down));
    try {
      st().edit((x) => void (x.harness.description = 'flaky work, more'));
      st().discardDraft(); // Back to the draft, while the Registry can't be reached
      await P.flushRegistry();
      expect(P.projects.getState().editing?.proposal).toBe('flaky');
      expect(st().draft).not.toBeNull();
      expect(describe_(st().doc)).toBe('flaky work, more');
      expect(toast()).toMatch(/The draft could not be shown again/u);
      // what was not saved is saved to the proposal again, never the version under it
      await new Promise((go) => setTimeout(go, 350));
      await P.flushRegistry();
      expect(describe_(fromDoc((await other.getProposal(id, 'flaky')).doc))).toBe('flaky work, more');
      st().edit((x) => void (x.harness.description = 'flaky work, kept'));
      await P.flushRegistry();
      expect(describe_(fromDoc((await other.getProposal(id, 'flaky')).doc))).toBe('flaky work, kept');
      // Try again leaves with what the editor shows now, never the older document
      st().ui.toast?.action?.run();
      await P.flushRegistry();
      expect(P.projects.getState().editing).toBeNull();
      expect(describe_(fromDoc((await other.getProposal(id, 'flaky')).doc))).toBe('flaky work, kept');
    } finally {
      P.setRegistryClient(registryClient(r.transport));
    }
    st().discardDraft();
    await P.flushRegistry();
    await P.closeProposal('flaky', (await other.getProposal(id, 'flaky')).revision);
    // Save version with nothing changed stays in the proposal
    expect(await P.proposeFrom(n, 'unchanged')).toBe(true);
    update();
    expect(toast()).toMatch(/No changes in proposal unchanged yet: nothing to publish/u);
    expect(P.projects.getState().editing?.proposal).toBe('unchanged');
    st().discardDraft();
    await P.flushRegistry();
    await P.closeProposal('unchanged', 1);
  });

  it('a proposal published elsewhere is said; a change made then is not kept, and leaving says so', async () => {
    const st = () => editor().getState();
    const n = versions.getState().list[0]!.n;
    expect(await P.proposeFrom(n, 'theirs-too')).toBe(true);
    st().edit((x) => void (x.harness.description = 'theirs too'));
    await P.flushRegistry();
    const pr = await other.getProposal(id, 'theirs-too');
    await other.publishProposal(id, 'theirs-too', pr.revision, (await other.getProject(id)).revision, 'published elsewhere');
    await deliver();
    await P.flushRegistry();
    expect(toast()).toMatch(/Proposal theirs-too was published or closed elsewhere/u);
    st().edit((x) => void (x.harness.description = 'too late'));
    await P.flushRegistry();
    expect(toast()).toMatch(/proposal theirs-too was published or closed elsewhere, so this change is not kept in it/u);
    st().discardDraft();
    await P.flushRegistry();
    expect(P.projects.getState().editing).toBeNull();
    expect(toast()).toMatch(/your last change was not kept/u);
    expect(versions.getState().list[0]?.note).toBe('published elsewhere');
  });

  it('a publish the Registry refuses keeps the editor in the proposal, with its changes', async () => {
    const st = () => editor().getState();
    const n = versions.getState().list[0]!.n;
    expect(await P.proposeFrom(n, 'late')).toBe(true);
    st().edit((x) => void (x.harness.description = 'late idea'));
    await P.flushRegistry();
    // another proposal from the same version is published first: main moved on
    await other.openProposal(id, 'early', n);
    await other.saveProposal(id, 'early', 1, { ...versions.getState().list[0]!.doc, harness: { ...versions.getState().list[0]!.doc.harness, description: 'early idea' } });
    await other.publishProposal(id, 'early', 2, (await other.getProject(id)).revision, 'early');
    await deliver();
    await P.flushRegistry();
    st().commitDraft(); // Save version
    await P.flushRegistry();
    expect(toast()).toMatch(/Proposal late was not published\. main moved on/u);
    expect(P.projects.getState().editing?.proposal).toBe('late');
    expect(describe_(st().doc)).toBe('late idea');
    st().discardDraft();
    await P.flushRegistry();
    await P.closeProposal('late', (await other.getProposal(id, 'late')).revision);
  });

  it('a proposal is not opened over an open draft', async () => {
    const st = () => editor().getState();
    await other.openProposal(id, 'third', versions.getState().list[0]!.n);
    st().startDraft();
    expect(await P.editProposal('third')).toBe(false);
    expect(toast()).toMatch(/Proposal third was not opened: the project's draft is open/u);
    st().discardDraft();
    await P.flushRegistry();
    await other.closeProposal(id, 'third', 1);
  });
});

/**
 * FLOW-121: a link to a project made elsewhere a moment ago, followed before this tab heard of it
 * (no `deliver()`): the list is read once before the link is refused. `project.list` reads go
 * through a gate the test opens, so "while the read is out" is a state, not a wait.
 */
describe('a link to a project this tab has not heard of yet (FLOW-121)', () => {
  /** The list reads this tab started, and the ones still held. */
  let lists = 0;
  let held: Array<() => void> | undefined;
  const gated: Transport = async (req, key) => {
    if (req.type === 'project.list') {
      lists++;
      if (held) await new Promise<void>((go) => held?.push(go));
    }
    return r.transport(req, key);
  };
  const hold = (): void => void (held = []);
  const release = (): void => {
    const go = held ?? [];
    held = undefined;
    for (const f of go) f();
  };
  const made = async (name: string): Promise<string> => (await other.createProject(undefined, name, changed(editor().getState().doc, name), 'first')).project;
  /** The browser's hash, faked: what was asked, and every rewrite. */
  const hashAt = (asked: string): HashPort & { now: string; rewrites: string[] } => {
    const at = { now: asked, rewrites: [] as string[], hash: () => at.now, replace: (h: string) => void (at.rewrites.push(h), (at.now = h)) };
    return at;
  };
  const clearToast = () => editor().getState().setUi({ toast: null });

  beforeAll(() => {
    P.setRegistryClient(registryClient(gated));
  });

  it('a project made elsewhere, not yet heard of, is found by one list read and opens', async () => {
    const fresh = await made('Just made');
    expect(P.projects.getState().items.some((p) => p.id === fresh)).toBe(false);
    const before = lists;
    expect(await P.listed(fresh)).toBe(true);
    expect(lists - before).toBe(1);
    expect(await P.openProject(fresh)).toBe(true);
    expect(P.projects.getState().current).toBe(fresh);
    // a known id is answered from memory: no read
    expect(await P.listed(fresh)).toBe(true);
    expect(lists - before).toBe(1);
  });

  it('an id nobody made: one read, then no; the open project stays', async () => {
    const open = P.projects.getState().current;
    const before = lists;
    expect(await P.listed('nobody-made-this')).toBe(false);
    expect(lists - before).toBe(1);
    expect(P.projects.getState().current).toBe(open);
  });

  it('a list read already out (a change heard) is joined, not doubled', async () => {
    const fresh = await made('Heard while held');
    hold();
    const before = lists;
    await deliver();
    await expect.poll(() => lists - before).toBe(1);
    const answer = P.listed(fresh);
    release();
    expect(await answer).toBe(true);
    expect(lists - before).toBe(1);
  });

  it('the link stays as asked while the list is read, then opens the project at the route asked', async () => {
    clearToast();
    const fresh = await made('Linked');
    const asked = href({ screen: 'versions' }, fresh);
    const { project, route } = parseLocation(asked);
    if (project === null) throw new Error('no project in the link');
    const at = hashAt(asked);
    hold();
    const done = followUnknown(asked, project, route, at);
    await expect.poll(() => held?.length).toBe(1);
    expect(toast()).toBe('');
    expect(at.rewrites).toEqual([]);
    release();
    await done;
    expect(P.projects.getState().current).toBe(fresh);
    expect(editor().getState().route).toEqual(route);
    expect(at.now).toBe(asked);
    expect(toast()).toBe('');
  });

  it('when the person goes elsewhere before the list answers, nothing opens', async () => {
    const open = P.projects.getState().current;
    const fresh = await made('Left behind');
    const asked = href({ screen: 'home' }, fresh);
    const at = hashAt(asked);
    hold();
    const done = followUnknown(asked, fresh, { screen: 'home' }, at);
    await expect.poll(() => held?.length).toBe(1);
    at.now = href({ screen: 'runs' }, open);
    release();
    await done;
    expect(P.projects.getState().current).toBe(open);
    expect(at.rewrites).toEqual([]);
  });

  it('a project that really is not there: said, and the hash becomes the open project', async () => {
    clearToast();
    const open = P.projects.getState().current;
    const asked = href({ screen: 'home' }, 'nobody-made-this');
    const at = hashAt(asked);
    await followUnknown(asked, 'nobody-made-this', { screen: 'home' }, at);
    expect(toast()).toBe(`No project "nobody-made-this" here: showing ${open}.`);
    expect(P.projects.getState().current).toBe(open);
    expect(parseLocation(at.now).project).toBe(open);
  });

  it('a list that could not be read is said with its reason, the link is kept, and Try again opens it', async () => {
    clearToast();
    const open = P.projects.getState().current;
    const fresh = await made('Read failed');
    const asked = href({ screen: 'home' }, fresh);
    const at = hashAt(asked);
    r.down(true);
    try {
      await followUnknown(asked, fresh, { screen: 'home' }, at);
    } finally {
      r.down(false);
    }
    expect(toast()).toContain('The project list could not be read');
    expect(toast()).toContain("can't be reached");
    expect(toast()).not.toContain('No project');
    expect(at.rewrites).toEqual([]);
    expect(P.projects.getState().current).toBe(open);
    editor().getState().ui.toast?.action?.run();
    await expect.poll(() => P.projects.getState().current).toBe(fresh);
    expect(at.now).toBe(asked);
  });
});
