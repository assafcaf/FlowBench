/**
 * Mount-point contract for T09 (Compile preview, Dress / export).
 *
 * routes.tsx renders
 *   `#/compile` → `CompilePreview` from apps/web/src/preview/index.tsx
 *   `#/export`  → `DressExport`    from apps/web/src/export/index.tsx
 * inside the shell's content area (below the header, right of the sidebar; full height, the
 * screen scrolls itself). Both get `MountProps`. T09 owns those two folders and keeps the two
 * export names; everything else it needs is here or in the store:
 *
 *   useEditor(selector)   React hook on the one store (doc, ui, route; see store/editor.ts)
 *   editor()              the store API (getState().goToStep / navigate / toast / pick / edit)
 *   useDiagnostics()      the live Diagnostic[] (validate/diagnostics.ts)
 *   sourceHash(doc)       from @flowbench/core: key compile caches on it (layout excluded)
 *
 * The Compile button in the header is enabled only when `hasErrors` is false; the preview should
 * still render a refusal (the list of errors) when opened by URL with errors.
 */
import type { Diagnostic, Slug, WorkflowFile } from '@flowbench/schema';
import type { Selection } from '../store/editor';

export interface MountProps {
  /** The current WorkflowFile (sole truth; read-only for previews). */
  doc: WorkflowFile;
  /** Same list `flowbench validate` prints, errors first. */
  diagnostics: Diagnostic[];
  hasErrors: boolean;
  /** Workflow open on the canvas (the root unless a nested one was entered). */
  workflow: Slug;
  /** The block or wire selected on the canvas, if any (preview marks its files/lines). */
  selection: Selection;
  /** Open the canvas on a block and centre it (for "Came from" chips). */
  goToStep: (workflow: Slug, step: Slug) => void;
}
