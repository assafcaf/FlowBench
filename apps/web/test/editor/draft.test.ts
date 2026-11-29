/** The agent may change the workflow only in a draft the person opened with Edit; Update and
 *  Discard keep the replaced version; a reload keeps the saved workflow and the draft apart. */
import { beforeEach, describe, expect, it } from "vitest";
import { createEditor, LOCKED } from "../../src/store/editor";
import {
  autosave,
  DRAFT_KEY,
  exampleDoc,
  loadSession,
  loadVersions,
  STORAGE_KEY,
  trackVersions,
  VERSIONS_KEY,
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

  it("Update keeps the draft and puts the old version aside; Discard goes back and keeps the draft", () => {
    const ed = createEditor(exampleDoc());
    trackVersions(ed);
    const saved = ed.getState().doc;
    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(saved, "v2"), "t1");
    ed.getState().commitDraft();
    expect(ed.getState().draft).toBeNull();
    expect(ed.getState().doc.harness.description).toBe("v2");
    expect(loadVersions()[0]).toMatchObject({
      note: "Before you applied the assistant's changes",
      doc: { harness: { description: saved.harness.description } },
    });

    const v2 = ed.getState().doc;
    ed.getState().startDraft();
    ed.getState().applyAgent(renamed(v2, "v3"), "t2");
    ed.getState().discardDraft();
    expect(ed.getState().doc).toBe(v2);
    expect(loadVersions().map((v) => v.note)).toEqual([
      "The assistant's draft you discarded",
      "Before you applied the assistant's changes",
    ]);
    expect(loadVersions()[0]!.doc.harness.description).toBe("v3");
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
    expect(mem.has(VERSIONS_KEY)).toBe(false); // trackVersions is not installed here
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
});
