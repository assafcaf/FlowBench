/**
 * The tool loop (docs/workflow-tools-spec.md WT3–WT9): one tool call reads the project's draft,
 * runs the tool (the `ToolSet` port: `@flowbench/mcp`'s `callTool`, the one the CLI and the studio
 * run) against an in-memory store holding it, and saves the result from the revision it read when
 * an edit tool changed it. A draft that moved meanwhile is never merged into or overwritten: the
 * agent is told to read it again.
 */
import { randomUUID } from 'node:crypto';
import { ProtectedPart, REASONS, protectedPartWords, refusedFor } from '@flowbench/contracts';
import type { Drafts } from './drafts.js';
import type { Doc, DocStore, ToolAnswer, ToolSet, ToolSpec } from './toolset.js';

/** The name every tool knows the draft by. */
export const DRAFT_FILE = 'workflow.json';

/** WT4: tools that need files on disk, which a draft in the Registry is not (the studio leaves them out too). */
export const DISK_ONLY: ReadonlySet<string> = new Set(['diff']);

/** WT6: what an edit tool answers when the server was started read-only. */
export const READ_ONLY = 'This conversation can only read the workflow: its tools were started read-only, so nothing was changed. Do not retry. Tell the person what you would change.';

/** WT16: what an edit answers while the turn's mode is not `edit`. */
export const ASK_MODE = 'This turn may only read the workflow: the person has not switched it to edit mode, so nothing was changed. Do not retry. Tell the person what you would change, and that they can switch to edit mode.';

/** WT5: what an edit answers when the draft moved on since it was read. */
export const DRAFT_MOVED = 'The draft changed since you read it: someone else saved it meanwhile, so your edit was not saved and nothing was overwritten. Run describe again to see the draft as it is now, then make your change again if it still applies.';

/** WT17 (ADR-0066): what `describe` adds when a person protected parts of the project. */
export const PROTECTED_NOTE = 'A person protected these parts of the project: keep each as it is, with what points at it. A save that changes one is refused. Tell the person if your task needs one changed.';

/** WT17: what an edit answers when the save changed a protected part. */
export const PROTECTED_REFUSED = 'The edit was not saved because it changes a part a person protected; nothing was changed. Run describe again, then make your change without touching:';

/** WT4: what a tool answers when it names any file but the draft. */
export const ONLY_THE_DRAFT = `Only the project's draft can be read or edited here: pass file "${DRAFT_FILE}".`;

/** WT9: how many of a refused draft's findings are named, at most. */
export const SHOWN_PROBLEMS = 5;

/**
 * Where the tools resolve `workflow.json`. No tool reaches the disk through it: the store answers
 * only for the draft's own path. Absolute in POSIX and Windows alike once resolved by the tools.
 */
export const DRAFT_CWD = '/flowbench-draft';

export interface ToolLoopOptions {
  tools: ToolSet;
  drafts: Drafts;
  project: string;
  readOnly: boolean;
  /** WT16: whether the turn may edit now, asked before each edit (absent: always). */
  editing?: () => Promise<boolean>;
  /** A fresh idempotency key per save (default: a random UUID). */
  newKey?: () => string;
}

/** The tools this server offers: every tool of the set but the disk-only ones. */
export function draftTools(tools: ToolSet): ToolSpec[] {
  return tools.tools.filter((t) => !DISK_ONLY.has(t.name));
}

/** A store holding one document, the draft, under `workflow.json`; any other name is refused. */
function draftStore(doc: Doc): { store: DocStore; written: () => Doc | undefined } {
  let written: Doc | undefined;
  const only = (path: string): void => {
    if (!isDraft(path)) throw new Error(ONLY_THE_DRAFT);
  };
  return {
    store: {
      exists: isDraft,
      read: (path) => {
        only(path);
        return { doc: written ?? doc, created: false };
      },
      write: (path, next) => {
        only(path);
        written = next;
      },
    },
    written: () => written,
  };
}

/** The draft's path as the tools resolve it, on POSIX (`/flowbench-draft/workflow.json`) or Windows (`C:\flowbench-draft\workflow.json`). */
function isDraft(path: string): boolean {
  return path.replaceAll('\\', '/').replace(/^[A-Za-z]:/, '') === `${DRAFT_CWD}/${DRAFT_FILE}`;
}

/** Run one tool by name against the project's draft. A refusal is an answer, never a throw. */
export async function runTool(o: ToolLoopOptions, name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const offered = draftTools(o.tools);
  const t = offered.find((x) => x.name === name);
  if (t === undefined) return { ok: false, error: `There is no tool "${name}".`, validNames: offered.map((x) => x.name) };
  if (!t.readOnly && o.readOnly) return { ok: false, error: READ_ONLY };
  if (!t.readOnly && o.editing !== undefined && !(await o.editing())) return { ok: false, error: ASK_MODE };
  // tools that take no file (the schema, examples, rule help) never need the draft
  const empty = draftStore({});
  if (!('file' in t.input)) return o.tools.call({ cwd: DRAFT_CWD, store: empty.store }, t.name, args);

  const read = await o.drafts.read(o.project);
  if (!read.ok) return { ok: false, error: read.error.message, code: read.error.code };
  const parsed = o.tools.parse(read.value.doc);
  if (!parsed.ok) {
    const shown = parsed.problems.slice(0, SHOWN_PROBLEMS);
    const more = parsed.problems.length - shown.length;
    return { ok: false, error: `The project's draft is not a workflow these tools can read, so nothing was changed. Fix it in the editor first: ${shown.join(' ')}${more > 0 ? ` And ${String(more)} more.` : ''}` };
  }
  const { store, written } = draftStore(parsed.doc);
  const called = o.tools.call({ cwd: DRAFT_CWD, store }, t.name, args);
  const parts = read.value.protected ?? [];
  // WT17: describe names the protected parts, so an agent plans around them
  const r = t.name === 'describe' && called.ok && parts.length > 0 ? { ...called, protected: parts.map(protectedPartWords), protectedNote: PROTECTED_NOTE } : called;
  const next = written();
  // WT7: only an edit that changed the document saves; reads, refusals and edits that change nothing never do
  if (t.readOnly || !r.ok || next === undefined || JSON.stringify(next) === JSON.stringify(parsed.doc)) return r;

  const saved = await o.drafts.save(o.project, next, read.value.revision, (o.newKey ?? randomUUID)());
  if (saved.ok) return { ...r, revision: saved.value.revision };
  if (saved.error.code === 'conflict') return { ok: false, error: DRAFT_MOVED, code: 'conflict' };
  if (refusedFor(saved.error, REASONS.protectedPart)) return { ok: false, error: `${PROTECTED_REFUSED} ${touchedWords(saved.error.details)}.`, code: 'refused' };
  return { ok: false, error: `The edit was not saved: ${saved.error.message}`, code: saved.error.code };
}

/** The parts a refused save touched, in words; the Registry names them in `details.parts`. */
function touchedWords(details: Record<string, unknown> | undefined): string {
  const parts = details?.['parts'];
  const named = Array.isArray(parts) ? parts.map((p) => {
    const part = ProtectedPart.safeParse(p);
    return part.success ? protectedPartWords(part.data) : undefined;
  }).filter((w): w is string => w !== undefined) : [];
  return named.length === 0 ? 'the protected parts describe lists' : named.join(', ');
}
