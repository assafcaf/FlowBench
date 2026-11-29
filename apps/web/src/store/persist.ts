/** Autosave to localStorage, open / save a workflow .json, and the default example. */
import { parseWorkflowText, type WorkflowFile } from '@flowbench/schema';
import type { StoreApi } from 'zustand/vanilla';
import example from '../../../../fixtures/pad-like/workflow.json';
import type { EditorState } from './editor';

export const STORAGE_KEY = 'flowbench.doc.v1';

/** The PAD-like example (fixtures/pad-like/workflow.json), loaded when nothing is saved. */
export const exampleDoc = (): WorkflowFile => structuredClone(example as unknown as WorkflowFile);

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The saved doc if it is at least a workflow-shaped object; else the example. */
export function loadDoc(): WorkflowFile {
  const s = storage();
  try {
    const raw = s?.getItem(STORAGE_KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<WorkflowFile>;
      if (v && typeof v === 'object' && Array.isArray(v.workflows) && v.library && typeof v.root === 'string') return v as WorkflowFile;
    }
  } catch {
    /* fall through to the example */
  }
  return exampleDoc();
}

/** Writes the doc 300 ms after the last change. Returns the unsubscribe. */
export function autosave(store: StoreApi<EditorState>, delay = 300): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return store.subscribe((st, prev) => {
    if (st.doc === prev.doc) return;
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      try {
        storage()?.setItem(STORAGE_KEY, JSON.stringify(st.doc));
      } catch {
        /* storage full or blocked: the in-memory doc is still the truth */
      }
    }, delay);
  });
}

/** The text a saved .json holds (what the CLI reads). */
export const docText = (doc: WorkflowFile): string => JSON.stringify(doc, null, 2) + '\n';

export function saveFile(doc: WorkflowFile): void {
  const blob = new Blob([docText(doc)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${doc.harness?.name || 'workflow'}.workflow.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Reads a picked file. Accepts any JSON with workflows + library + root, even with schema
 * problems (they show in the Validate drawer); refuses non-JSON with a plain message.
 */
export async function readFile(file: File): Promise<{ ok: true; doc: WorkflowFile; problems: number } | { ok: false; message: string }> {
  const text = await file.text();
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, message: `${file.name} is not JSON. Pick a FlowBench workflow .json file.` };
  }
  const o = v as Partial<WorkflowFile>;
  if (!o || typeof o !== 'object' || !Array.isArray(o.workflows) || !o.library || typeof o.root !== 'string')
    return { ok: false, message: `${file.name} is not a FlowBench workflow: it needs format, harness, library, workflows and root.` };
  const parsed = parseWorkflowText(text);
  return { ok: true, doc: o as WorkflowFile, problems: parsed.ok ? 0 : parsed.diagnostics.length };
}
