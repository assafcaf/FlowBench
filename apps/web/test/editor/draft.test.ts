/** The agent may change the workflow only in a draft the person opened with Edit; Update and
 *  Discard keep the replaced version; a reload keeps the saved workflow and the draft apart. */
import { beforeEach, describe, expect, it } from "vitest";
import { bumpPatch, createEditor, LOCKED } from "../../src/store/editor";
import {
  autosave,
  DRAFT_KEY,
  exampleDoc,
  loadSession,
  loadVersions,
  STORAGE_KEY,
  trackVersions,
  versionsKey,
  ensureHistory,
  setVersionScope,
  changeCount,
} from "../../src/store/persist";

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});
const renamed = (d: ReturnType<typeof exampleDoc>, description: string) => ({
  ...d,
  harness: { ...d.harness, description },
});
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("assistant draft", () => {
  it("ignores agent edits until Edit, then edits only the draft", () => {
    const ed = createEditor(exampleDoc());
    const saved = ed.getState().doc;
    ed.getState().applyAgent(renamed(saved, "x"), "t1");
    expect(ed.getState().doc).toBe(saved);
    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(saved, "y"), "t2");
    expect(ed.getState().doc.harness.description).toBe("y");
    expect(ed.getState().draft!.base).toBe(saved);
  });

  it("each Update saves the next version with everything since Edit; Discard saves nothing", () => {
    const ed = createEditor(exampleDoc());
    const saved = ed.getState().doc;
    expect(ensureHistory(saved).map((v) => v.n)).toEqual([1]);
    trackVersions(ed);
    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(saved, "a"), "t1");
    ed.getState().applyAgent(renamed(ed.getState().doc, "b"), "t2");
    ed.getState().commitDraft();
    expect(loadVersions().map((v) => v.n)).toEqual([2, 1]);
    expect(loadVersions()[0]!.doc.harness.description).toBe("b");
    expect(loadVersions()[0]!.note).toBe("project settings");

    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(ed.getState().doc, "c"), "t3");
    ed.getState().discardDraft();
    expect(loadVersions().map((v) => v.n)).toEqual([2, 1]);

    ed.getState().startDraft();
    ed.getState().commitDraft(); // nothing changed: no new version
    expect(loadVersions().map((v) => v.n)).toEqual([2, 1]);
  });

  it("versions belong to a project", () => {
    setVersionScope("a");
    ensureHistory(exampleDoc());
    setVersionScope("b");
    expect(loadVersions()).toEqual([]);
    setVersionScope("a");
    expect(loadVersions().map((v) => v.n)).toEqual([1]);
    setVersionScope("p1");
  });

  it("autosave writes the saved workflow and the draft apart; a reload restores both", async () => {
    const ed = createEditor(exampleDoc());
    autosave(ed, 0);
    const saved = ed.getState().doc;
    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(saved, "draft"), "t1");
    await tick();
    expect(JSON.parse(mem.get(STORAGE_KEY)!).harness.description).toBe(
      saved.harness.description,
    );
    expect(JSON.parse(mem.get(DRAFT_KEY)!).doc.harness.description).toBe(
      "draft",
    );
    const back = loadSession();
    expect(back.doc.harness.description).toBe("draft");
    expect(back.draft!.base.harness.description).toBe(
      saved.harness.description,
    );
    ed.getState().commitDraft();
    await tick();
    expect(mem.has(DRAFT_KEY)).toBe(false);
    expect(JSON.parse(mem.get(STORAGE_KEY)!).harness.description).toBe("draft");
    expect(mem.has(versionsKey("p1"))).toBe(false); // trackVersions is not installed here
  });

  it("the app locks every change until Edit; undo never reaches past the saved workflow", () => {
    const ed = createEditor(exampleDoc(), { requireDraft: true });
    const saved = ed.getState().doc;
    ed.getState().edit((d) => (d.harness.description = "locked"));
    expect(ed.getState().doc).toBe(saved);
    expect(ed.getState().ui.toast?.text).toBe(LOCKED);
    ed.getState().startDraft();
    ed.getState().edit((d) => (d.harness.description = "one"));
    ed.getState().edit((d) => (d.harness.description = "two"));
    ed.getState().undo();
    ed.getState().undo();
    ed.getState().undo();
    expect(ed.getState().doc).toBe(saved);
    ed.getState().redo();
    ed.getState().commitDraft();
    expect(ed.getState().doc.harness.description).toBe("one");
    ed.getState().undo();
    expect(ed.getState().doc.harness.description).toBe("one");
  });

  it("Save version bumps the harness patch, unless the draft set the harness version itself", () => {
    expect(bumpPatch("0.1.0")).toBe("0.1.1");
    expect(bumpPatch("2.3.9-rc.1")).toBe("2.3.10");
    expect(bumpPatch("next")).toBe("next");
    const ed = createEditor(exampleDoc());
    const v0 = ed.getState().doc.harness.version;
    trackVersions(ed);
    ensureHistory(ed.getState().doc);
    ed.getState().startDraft();
    ed.getState().commitDraft(); // nothing changed: no bump, no version
    expect(ed.getState().doc.harness.version).toBe(v0);
    ed.getState().startDraft();
    ed.getState().edit((d) => void (d.workflows[0]!.description = "changed"));
    ed.getState().commitDraft();
    expect(ed.getState().doc.harness.version).toBe(bumpPatch(v0));
    expect(loadVersions()[0]!.doc.harness.version).toBe(bumpPatch(v0));
    expect(loadVersions()[0]!.note).not.toContain("project settings");
    ed.getState().startDraft();
    ed.getState().edit((d) => void (d.harness.version = "1.0.0"));
    ed.getState().commitDraft();
    expect(ed.getState().doc.harness.version).toBe("1.0.0");
    expect(loadVersions().map((v) => v.n)).toEqual([3, 2, 1]);
  });

  it("Discard draft can be undone while nothing else changed", () => {
    const ed = createEditor(exampleDoc(), { requireDraft: true });
    const saved = ed.getState().doc;
    ed.getState().startDraft();
    ed.getState().edit((d) => void (d.workflows[0]!.description = "draft work"));
    const since = ed.getState().draft!.since;
    ed.getState().discardDraft();
    expect(ed.getState().doc).toBe(saved);
    expect(ed.getState().restoreDraft()).toBe(true);
    expect(ed.getState().doc.workflows[0]!.description).toBe("draft work");
    expect(ed.getState().draft).toEqual({ base: saved, since });
    // a new draft replaces the discarded one: nothing to restore
    ed.getState().discardDraft();
    ed.getState().startDraft();
    ed.getState().discardDraft();
    expect(ed.getState().restoreDraft()).toBe(false);
  });

  it("counts the draft's changes", () => {
    const a = exampleDoc();
    expect(changeCount(a, a)).toBe(0);
    const b = structuredClone(a);
    b.workflows[0]!.steps[1]!.name = "x";
    b.workflows[0]!.connections.pop();
    b.library.agents.pop();
    expect(changeCount(a, b)).toBe(3);
    const c = structuredClone(a);
    c.workflows[0]!.layout = { positions: {} };
    expect(changeCount(a, c)).toBe(1);
  });

  it("a locked edit offers Edit in its toast", () => {
    const ed = createEditor(exampleDoc(), { requireDraft: true });
    ed.getState().edit((d) => void (d.root = "x"));
    const t = ed.getState().ui.toast!;
    expect(t.text).toBe(LOCKED);
    expect(t.action?.label).toBe("Edit");
    t.action!.run();
    expect(ed.getState().draft).not.toBeNull();
  });
});
