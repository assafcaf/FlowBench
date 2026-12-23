/**
 * The app over the real Registry (in process): load, autosave and its conflict, Save version,
 * Discard draft, open an earlier version, project switch / create / delete, an import at first
 * load, and a Registry that can't be reached. One app, one Registry: the tests run in order.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { bumpPatch, createEditor, editor, installEditor } from '../../src/store/editor';
import { changeSummary, exampleDoc } from '../../src/store/persist';
import { fromDoc, registryClient } from '../../src/registry/client';
import { LEGACY } from '../../src/registry/legacy';
import * as P from '../../src/store/projects';
import { compareBase, draftToFix, openAsDraft, versions } from '../../src/store/versions';
import { update } from '../../src/claude/draft';
import { partsOf } from '../../src/project/ProtectedBlock';
import { inProcess, memoryStorage } from './support';

const r = inProcess();
const other = r.other();
const describe_ = (d: WorkflowFile) => d.harness.description;
const toast = () => editor().getState().ui.toast?.text ?? '';

beforeAll(async () => {
  P.setRegistryClient(registryClient(r.transport));
  // This browser held one project of its own (q1, with two versions) before the cut-over.
  const old = memoryStorage({
    [LEGACY.projects]: { current: 'q1', items: [{ id: 'q1', name: 'Kept', updatedAt: 5 }] },
    [LEGACY.doc]: { ...exampleDoc(), harness: { ...exampleDoc().harness, name: 'kept', description: 'v2' } },
    [LEGACY.history('q1')]: [
      { id: 'b', n: 2, at: 2000, note: 'two', doc: { ...exampleDoc(), harness: { ...exampleDoc().harness, name: 'kept', description: 'v2' } } },
      { id: 'a', n: 1, at: 1000, note: 'one', doc: { ...exampleDoc(), harness: { ...exampleDoc().harness, name: 'kept', description: 'v1' } } },
    ],
  });
  const { loaded, report } = await P.bootRegistry({ storage: old, preferred: null });
  expect(report).toEqual({ imported: ['q1'], failed: [] });
  expect(old.mem.size).toBe(0);
  const store = createEditor(loaded.doc, { draft: loaded.draft, requireDraft: true });
  installEditor(store);
  P.syncRegistry(store, loaded, 0);
});

describe('load', () => {
  it('opens the imported project at its newest version, with every version listed', () => {
    expect(P.projects.getState().current).toBe('q1');
    expect(P.projects.getState().items.map((p) => p.id)).toEqual(['q1']);
    expect(editor().getState().draft).toBeNull();
    expect(describe_(editor().getState().doc)).toBe('v2');
    expect(versions.getState().list.map((v) => [v.n, v.note])).toEqual([
      [2, 'two'],
      [1, 'one'],
    ]);
  });

  it('an empty Registry starts with the example as the first project', async () => {
    const fresh = inProcess();
    P.setRegistryClient(registryClient(fresh.transport));
    try {
      const { loaded } = await P.bootRegistry({});
      expect(loaded.id).toBe('p1');
      expect(loaded.doc).toEqual(exampleDoc());
      expect(loaded.versions.map((v) => v.n)).toEqual([1]);
    } finally {
      P.setRegistryClient(registryClient(r.transport));
      await P.refreshProjects();
      P.projects.setState({ current: 'q1' });
    }
  });
});

describe('the draft', () => {
  it('autosaves an open draft to the Registry from the revision it read', async () => {
    const st = editor().getState();
    st.startDraft();
    st.edit((d) => void (d.harness.description = 'drafting'));
    await P.flushRegistry();
    const d = await other.getDraft('q1');
    expect(describe_(d.doc as unknown as WorkflowFile)).toBe('drafting');
    expect((await other.getProject('q1')).draftChanged).toBe(true);
    // A reload opens the same draft over the newest version.
    const back = await P.readProject('q1');
    expect(describe_(back.doc)).toBe('drafting');
    expect(describe_(back.draft!.base)).toBe('v2');
  });

  it('a conflict re-reads the draft and says so; it never overwrites', async () => {
    const now = await other.getDraft('q1');
    await other.saveDraft('q1', now.revision, { ...(now.doc as unknown as WorkflowFile), harness: { ...(now.doc as unknown as WorkflowFile).harness, description: 'theirs' } });
    editor().getState().edit((d) => void (d.harness.description = 'mine'));
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getDraft('q1')).doc))).toBe('theirs');
    expect(describe_(editor().getState().doc)).toBe('theirs');
    expect(editor().getState().draft).not.toBeNull();
    expect(toast()).toMatch(/changed somewhere else.*not saved/);
    // From the revision read again, the next change saves.
    editor().getState().edit((d) => void (d.harness.description = 'mine again'));
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getDraft('q1')).doc))).toBe('mine again');
  });

  it('Discard draft resets the Registry draft to the newest version', async () => {
    editor().getState().discardDraft();
    await P.flushRegistry();
    expect(describe_(editor().getState().doc)).toBe('v2');
    const p = await other.getProject('q1');
    expect(p.draftChanged).toBe(false);
    expect(r.sent.at(-1)?.type).toBe('draft.reset');
  });

  it('Save version publishes the draft with the note changeSummary gives', async () => {
    const st = editor().getState();
    st.startDraft();
    const base = editor().getState().doc;
    st.edit((d) => void (d.workflows[0]!.description = 'shipped'));
    update();
    const saved = editor().getState().doc;
    await P.flushRegistry();
    // The toast names the version the Registry gave, not the one before it.
    expect(toast()).toBe('Saved v3');
    const list = await other.listVersions('q1');
    expect(list.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(list[0]!.note).toBe(changeSummary(base, saved));
    expect(versions.getState().list[0]).toMatchObject({ n: 3, note: list[0]!.note, hash: list[0]!.hash });
    expect((await other.getProject('q1')).draftChanged).toBe(false);
    // A draft that made no version says so, with the current number.
    editor().getState().startDraft();
    update();
    await P.flushRegistry();
    expect(versions.getState().list[0]!.n).toBe(3);
    expect(toast()).toBe('No changes: still v3.');
  });

  it('opens an earlier version as a draft: the Registry draft starts from it, and that doc is saved as the draft', async () => {
    const newestVersion = versions.getState().list[0]!.doc.harness.version;
    expect(openAsDraft(1)).toBe(true);
    await P.flushRegistry();
    const draft = await other.getDraft('q1');
    const d = draft.doc as unknown as WorkflowFile;
    expect(describe_(d)).toBe('v1');
    // ADR-0065: it starts from v1, on v1's branch, and the draft's base is v1 itself
    expect([draft.basedOn, draft.branch]).toEqual([1, 'main']);
    expect(describe_(editor().getState().draft!.base)).toBe('v1');
    // the harness version only goes forward: past the newest's
    expect(d.harness.version).toBe(bumpPatch(newestVersion));
    // ADR-0058, P7-2: "Open as draft" with a draft already open opens that draft and says so; it is never replaced
    const open = editor().getState().draft;
    expect(draftToFix(2)).toBe(true);
    expect(editor().getState().draft).toBe(open);
    expect(toast()).toBe("Your open draft is shown: change what v2's problem names there, and save a version.");
    // ADR-0065: Discard goes back to the version the draft started from, v1, not the newest
    editor().getState().discardDraft();
    await P.flushRegistry();
    const rested = await other.getDraft('q1');
    expect([rested.basedOn, rested.hash]).toEqual([1, versions.getState().list.find((v) => v.n === 1)!.hash]);
    expect(describe_(editor().getState().doc)).toBe('v1');
    expect(editor().getState().draft).toBeNull();
    // with none open: the version the draft stands on opens as Edit opens it
    expect(draftToFix(1)).toBe(true);
    expect(describe_(editor().getState().doc)).toBe('v1');
    editor().getState().discardDraft();
    // and the newest opens as a draft again; discarding that rests on the newest
    const newest = versions.getState().list[0]!;
    expect(draftToFix(newest.n)).toBe(true);
    await P.flushRegistry();
    expect(editor().getState().draft).not.toBeNull();
    editor().getState().discardDraft();
    await P.flushRegistry();
    expect(describe_(editor().getState().doc)).toBe(describe_(newest.doc));
    expect((await other.getProject('q1')).draftChanged).toBe(false);
  });

  it("shows the assistant's changes to the Registry draft as one undo step, and never saves them back", async () => {
    const st = editor().getState();
    // Locked: nothing to show the change in.
    expect(await P.showAssistantDraft('t0')).toBe(false);
    st.startDraft();
    const base = editor().getState().doc;
    // The assistant's tools write the draft as the person (here: another client of the Registry).
    const agentWrites = async (description: string) => {
      const now = await other.getDraft('q1');
      await other.saveDraft('q1', now.revision, { ...(now.doc as unknown as WorkflowFile), harness: { ...(now.doc as unknown as WorkflowFile).harness, description } });
    };
    await agentWrites('agent one');
    expect(await P.showAssistantDraft('t1')).toBe(true);
    await agentWrites('agent two');
    expect(await P.showAssistantDraft('t1')).toBe(true);
    // Nothing new: nothing shown.
    expect(await P.showAssistantDraft('t1')).toBe(false);
    expect(describe_(editor().getState().doc)).toBe('agent two');
    expect(editor().getState().past).toEqual([base]);
    const writes = r.sent.length;
    await P.flushRegistry();
    expect(r.sent.slice(writes).filter((x) => x.type === 'draft.save')).toEqual([]);
    // One Undo takes the turn back; that is the person's change, saved from the revision read.
    editor().getState().undo();
    expect(editor().getState().doc).toBe(base);
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getDraft('q1')).doc))).toBe('v2');
    expect(toast()).not.toMatch(/changed somewhere else/);
    editor().getState().discardDraft();
    await P.flushRegistry();
  });
});

describe('projects', () => {
  let made = '';
  it('creates a blank project and opens it; switching back keeps both', async () => {
    made = (await P.createProject('Data pipeline'))!;
    // the id is the Registry's; the name stays as typed (ADR-0052)
    expect(made).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(P.projects.getState().items.find((p) => p.id === made)?.name).toBe('Data pipeline');
    expect(P.projects.getState().current).toBe(made);
    expect(editor().getState().doc.workflows.map((w) => w.id)).toEqual(['main']);
    expect(versions.getState().list.map((v) => v.n)).toEqual([1]);
    expect(await P.openProject('q1')).toBe(true);
    expect(describe_(editor().getState().doc)).toBe('v2');
    expect(versions.getState().list.map((v) => v.n)).toEqual([3, 2, 1]);
    expect(P.projectDoc(made)?.harness.name).toBe('data-pipeline');
  });

  it('a name in use is refused, offering the free one the Registry suggests', async () => {
    expect(await P.createProject('data PIPELINE')).toBeUndefined();
    const t = editor().getState().ui.toast!;
    expect(t.text).toMatch(/"data PIPELINE" already exists/);
    expect(t.action?.label).toBe('Use "data PIPELINE 2"');
    expect(P.projects.getState().current).toBe('q1');
  });

  it('a free-name create that keeps losing the name to another tab stops after a fixed number of tries', async () => {
    const fresh = inProcess();
    const rival = fresh.other();
    let creates = 0;
    // Another tab always takes the name this one is about to use, just before it does.
    const racing: typeof fresh.transport = async (req, key) => {
      if (req.type === 'project.create') {
        creates++;
        const b: unknown = req.body;
        if (typeof b !== 'object' || b === null || !('name' in b) || typeof b.name !== 'string') throw new Error('project.create sent no name.');
        await rival.createProject(undefined, b.name, exampleDoc(), 'theirs');
      }
      return fresh.transport(req, key);
    };
    P.setRegistryClient(registryClient(racing));
    try {
      expect(await P.createProject('Race', exampleDoc(), { freeName: true })).toBeUndefined();
      expect(creates).toBe(P.FREE_NAME_TRIES);
      expect(toast()).toMatch(/10 free names in a row were taken/);
    } finally {
      P.setRegistryClient(registryClient(r.transport));
      await P.refreshProjects();
    }
  });

  it('switching projects keeps the open draft: it is saved first and there again on return (authoring #25)', async () => {
    const st = () => editor().getState();
    st().startDraft();
    st().edit((d) => void (d.harness.description = 'kept across a switch'));
    expect(await P.openProject(made, { screen: 'run', rid: 'r-1' })).toBe(true);
    expect(P.projects.getState().current).toBe(made);
    expect(st().draft).toBeNull();
    expect(st().route).toMatchObject({ screen: 'run', rid: 'r-1' });
    expect(describe_(fromDoc((await other.getDraft('q1')).doc))).toBe('kept across a switch');
    expect(await P.openProject('q1')).toBe(true);
    expect(st().draft).not.toBeNull();
    expect(describe_(st().doc)).toBe('kept across a switch');
    st().discardDraft();
    await P.flushRegistry();
  });

  it('a draft that could not be saved holds the switch, so nothing is left unsaved', async () => {
    const st = () => editor().getState();
    st().startDraft();
    st().edit((d) => void (d.harness.description = 'not yet saved'));
    r.down(true);
    try {
      expect(await P.openProject(made)).toBe(false);
      expect(P.projects.getState().current).toBe('q1');
      expect(toast()).toMatch(/could not be saved, so this project stays open/);
    } finally {
      r.down(false);
    }
    await P.flushRegistry();
    st().discardDraft();
    await P.flushRegistry();
  });

  it('deletes only a project that is not open', async () => {
    await P.deleteProject('q1');
    expect(toast()).toMatch(/Open another project/);
    await P.deleteProject(made);
    expect(P.projects.getState().items.map((p) => p.id)).toEqual(['q1']);
    expect(P.projectDoc(made)).toBeUndefined();
    await expect(other.getProject(made)).rejects.toThrow(/deleted/);
  });

  it('Save version of a workflow with no step saves it and says plainly that it will not run (F31)', async () => {
    const st = editor().getState();
    st.startDraft();
    st.edit((d) => {
      for (const w of d.workflows) {
        w.steps = w.steps.filter((x) => x.kind === 'trigger' || x.kind === 'end');
        w.connections = [];
      }
    });
    update();
    await P.flushRegistry();
    const v = versions.getState().list[0];
    expect(v?.n).toBe(4);
    // the Registry's verdict, in the compiler's words (QA P13-1): never "has errors"
    expect(toast()).toMatch(/^Saved v4\. It won't run yet: ".+" has no step between its Trigger and its End/);
    expect(v?.verdict.runnable).toBe(false);
  });
});

describe('a version whose kept plan this FlowBench cannot read (P7-2)', () => {
  it('Save version with no change publishes it again, unchanged, and then has nothing to publish again', async () => {
    const id = P.projects.getState().current;
    // the newest version is one that compiles: an earlier one that runs, saved again
    const runs = versions.getState().list.find((v) => v.verdict.runnable);
    if (!runs) throw new Error('the project has no version that runs');
    expect(openAsDraft(runs.n)).toBe(true);
    // the Registry's draft moves to it first (ADR-0065), then the draft opens
    await P.flushRegistry();
    update();
    await P.flushRegistry();
    await expect.poll(() => versions.getState().list[0]?.verdict.runnable).toBe(true);
    const newest = versions.getState().list[0];
    if (!newest) throw new Error('the project has no version');
    const n = newest.n;
    r.planUnreadable(id, n);
    versions.getState().set((await P.readProject(id)).versions);
    expect(versions.getState().list[0]).toMatchObject({ n, republish: 'plan-unreadable', verdict: { runnable: false } });
    editor().getState().startDraft();
    update();
    await P.flushRegistry();
    await expect.poll(() => versions.getState().list[0]?.n).toBe(n + 1);
    const [now, before] = versions.getState().list;
    expect(now?.hash).toBe(before?.hash);
    expect(now?.republish).toBeUndefined();
    expect(now?.verdict.runnable).toBe(true);
    expect(toast()).toBe(`Saved v${n + 1}: v${n} published again, unchanged, with today's build.`);
    expect(r.sent.some((x) => x.type === 'version.republish' && x.key)).toBe(true);
    expect((await other.getProject(id)).draftChanged).toBe(false);
    // the new one runs as it is: Save version says no changes, and the Registry refuses to publish it again
    editor().getState().startDraft();
    update();
    await P.flushRegistry();
    expect(toast()).toBe(`No changes: still v${n + 1}.`);
    await expect(P.republishVersion(n + 1)).rejects.toThrow(/runs as it is kept, so there is nothing to publish again/u);
    // a refused one does not hold the writes after it
    await expect(P.republishVersion(n)).resolves.toMatchObject({ n: n + 2 });
  });
});

describe('when the Registry can\'t be reached', () => {
  it('boot fails plainly, with nothing taken from this browser', async () => {
    r.down(true);
    try {
      await expect(P.bootRegistry({ storage: memoryStorage({}) })).rejects.toThrow(/can't be reached/);
    } finally {
      r.down(false);
    }
  });

  it('an autosave says the change was not saved, and Try again saves it', async () => {
    editor().getState().startDraft();
    r.down(true);
    editor().getState().edit((d) => void (d.harness.description = 'offline'));
    await P.flushRegistry();
    const t = editor().getState().ui.toast!;
    expect(t.text).toMatch(/not saved.*can't be reached/);
    expect(t.action?.label).toBe('Try again');
    r.down(false);
    t.action!.run();
    await P.flushRegistry();
    expect(describe_(fromDoc((await other.getDraft('q1')).doc))).toBe('offline');
    editor().getState().discardDraft();
    await P.flushRegistry();
  });
});

describe('branches (ADR-0065)', () => {
  it('starts a branch from an earlier version: its versions name where they came from, and Discard stays on the branch', async () => {
    const id = P.projects.getState().current;
    await P.flushRegistry();
    const list = versions.getState().list;
    const from = list[list.length - 1]!;
    expect(openAsDraft(from.n, 'explore')).toBe(true);
    await P.flushRegistry();
    const d = await other.getDraft(id);
    expect([d.basedOn, d.branch]).toEqual([from.n, 'explore']);
    expect(versions.getState().from).toEqual({ n: from.n, branch: 'explore' });
    // nothing published on it yet: Discard keeps the new branch, at the version it started from
    editor().getState().discardDraft();
    await P.flushRegistry();
    const kept = await other.getDraft(id);
    expect([kept.basedOn, kept.branch]).toEqual([from.n, 'explore']);
    // an edit saved as a version lands on the branch, from that version
    editor().getState().startDraft();
    editor().getState().edit((x) => void (x.harness.description = 'an idea'));
    update();
    await P.flushRegistry();
    const made = versions.getState().list[0]!;
    expect([made.parent, made.branch]).toEqual([from.n, 'explore']);
    expect((await other.listVersions(id))[0]).toMatchObject({ version: made.n, parent: from.n, branch: 'explore' });
    expect(versions.getState().from).toEqual({ n: made.n, branch: 'explore' });
    // compared with where it came from, not the version before it
    expect(compareBase(versions.getState().list, made)).toMatchObject({ v: { n: from.n }, parent: true });
    // a reload stands where the Registry's draft stands
    const back = await P.readProject(id);
    expect([back.basedOn, back.branch, back.draft]).toEqual([made.n, 'explore', null]);
  });

  it('Discard after opening an older version of main stays on main at that version, with no refusal', async () => {
    const id = P.projects.getState().current;
    const one = versions.getState().list.find((v) => v.n === 1)!;
    expect(openAsDraft(1)).toBe(true);
    await P.flushRegistry();
    editor().getState().edit((x) => void (x.harness.description = 'reverting'));
    await P.flushRegistry();
    editor().getState().discardDraft();
    await P.flushRegistry();
    const d = await other.getDraft(id);
    expect([d.basedOn, d.branch, d.hash]).toEqual([1, 'main', one.hash]);
    expect(toast()).not.toMatch(/Try again|refused|not/u);
  });

  it('never replaces a draft the person opened before the version could be opened', async () => {
    const id = P.projects.getState().current;
    const before = await other.getDraft(id);
    const target = versions.getState().list.find((v) => v.n !== before.basedOn)!;
    expect(openAsDraft(target.n)).toBe(true);
    // Edit, before the Registry's draft moved
    editor().getState().startDraft();
    editor().getState().edit((x) => void (x.harness.description = 'mine'));
    await P.flushRegistry();
    expect(toast()).toBe(`v${target.n} was not opened: a draft is open. Save or discard it first.`);
    expect(describe_(editor().getState().doc)).toBe('mine');
    expect((await other.getDraft(id)).basedOn).toBe(before.basedOn);
    editor().getState().discardDraft();
    await P.flushRegistry();
  });

  it('a conflict while opening a version shows what the Registry holds, and stands where its draft stands', async () => {
    const id = P.projects.getState().current;
    const now = await other.getDraft(id);
    await other.saveDraft(id, now.revision, { ...fromDoc(now.doc), harness: { ...fromDoc(now.doc).harness, description: 'theirs' } });
    const target = versions.getState().list.find((v) => v.n !== now.basedOn)!;
    expect(openAsDraft(target.n)).toBe(true);
    await P.flushRegistry();
    expect(toast()).toMatch(/changed somewhere else/u);
    const d = await other.getDraft(id);
    expect(versions.getState().from).toEqual({ n: d.basedOn, branch: d.branch });
    expect(describe_(editor().getState().doc)).toBe('theirs');
    editor().getState().discardDraft();
    await P.flushRegistry();
  });
});

describe('protected parts (ADR-0066)', () => {
  it('a person protects parts from the project settings; an agent’s save that changes one is refused, and the person’s own edits still save', async () => {
    const id = P.projects.getState().current;
    await P.flushRegistry();
    const doc = editor().getState().doc;
    const groups = partsOf(doc);
    // picked from the project's own Library, workflows, steps and parameters
    expect(groups.map((g) => g.group)).toContain('Agents');
    expect(groups.map((g) => g.group)).toContain('Workflows');
    const agent = groups.find((g) => g.group === 'Agents')!.items[0]!;
    const set = await P.protectParts([agent.part]);
    expect(set).toEqual({ absent: [] });
    expect(P.projects.getState().protected).toEqual([agent.part]);
    const d = await other.getDraft(id);
    expect(d.protected).toEqual([agent.part]);
    // what the Gateway sends for an agent: the same save, which must keep the protected parts
    const changed = fromDoc(d.doc);
    changed.library.agents[0]!.description = 'looser';
    await expect(other.ask('draft.save', { project: id, expectedRevision: d.revision, doc: changed as never, keep: 'protected' })).rejects.toMatchObject({ error: { reason: 'protected-part' } });
    // the person's own edit of that agent saves: the list never limits a person
    editor().getState().startDraft();
    editor().getState().edit((x) => void (x.library.agents[0]!.description = 'tighter'));
    await P.flushRegistry();
    expect(fromDoc((await other.getDraft(id)).doc).library.agents[0]!.description).toBe('tighter');
    // a reload reads the list with the draft
    expect((await P.readProject(id)).protected).toEqual([agent.part]);
    expect(await P.protectParts([])).toEqual({ absent: [] });
    expect(P.projects.getState().protected).toEqual([]);
    editor().getState().discardDraft();
    await P.flushRegistry();
  });
});
