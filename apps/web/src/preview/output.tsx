/**
 * What Compile and Dress show, and the one way they name it (devtools-dx F3, F5).
 * - The doc they compile: the open doc; while a draft has errors, the saved version it sits on
 *   (dimmed under a banner) instead of a blank page, so you still see the last good output.
 * - The harness identity: name, harness version, the project version (vN, or "draft on vN") and
 *   the short tree hash, the same on every output screen, the zip and the branch.
 */
import type { FileTree, WorkflowFile } from '@flowbench/schema';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { useVersions } from '../store/versions';
import { Icon } from '../ui/Icon';
import { diagnose, errorsOf } from '../validate/diagnostics';
import { shortHash } from './compile';
import './preview.css';

export interface OutputDoc {
  doc: WorkflowFile;
  /** Showing the saved version because the draft has errors. */
  fallback: boolean;
  /** Errors in the draft (when falling back). */
  draftErrors: number;
}

/** The doc to compile: the draft, or the saved version when the draft has errors and it has none. */
export function outputDoc(doc: WorkflowFile, hasErrors: boolean, base: WorkflowFile | undefined): OutputDoc | null {
  if (!hasErrors) return { doc, fallback: false, draftErrors: 0 };
  if (base && !errorsOf(diagnose(base)).length) return { doc: base, fallback: true, draftErrors: errorsOf(diagnose(doc)).length };
  return null;
}

export interface HarnessIdentity {
  name: string;
  version: string;
  /** The project's saved version number (the one the draft sits on while drafting). */
  n?: number;
  drafting: boolean;
  hash: string;
}

/** Identity of what a screen shows. `fallback`: it shows the saved version, not the draft. */
export function useHarnessIdentity(doc: WorkflowFile, tree: FileTree, fallback = false): HarnessIdentity {
  const drafting = useEditor((s) => !!s.draft) && !fallback;
  const n = useVersions()[0]?.n;
  return { name: doc.harness.name, version: doc.harness.version, ...(n ? { n } : {}), drafting, hash: tree.hash };
}

/** "ship v1 · #e221542b" (or "ship draft · #…"): the harness, shown once, on Compile. The
 *  semver is in the zip name; the hash copies on click. */
export function HarnessId({ id, className = '' }: { id: HarnessIdentity; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={`fb-hid ${className}`}>
      <span className="x-name">{id.name}</span>
      {id.n ? <span className="x-pv">{id.drafting ? 'draft' : `v${id.n}`}</span> : null}
      <button
        type="button"
        className="x-hash"
        aria-label={`Copy tree hash ${id.hash}`}
        onClick={() => {
          void navigator.clipboard?.writeText(id.hash).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        #{shortHash(id.hash)}
        {copied ? <Icon name="check" size={12} className="x-ok" /> : null}
      </button>
    </span>
  );
}

/* ───────── a link to one compiled file ───────── */

/**
 * `#/p/<project>/compile/<repo path>` opens Compile on that file (the route parser ignores what
 * follows `compile`, and the app rewrites the hash, so the path is caught here, before that).
 * Pages link to a file with `compileFileHref(href({ screen: 'compile' }), '.claude/agents/planner.md')`.
 */
export const compileFileHref = (compileHref: string, path: string) => `${compileHref}/${path.split('/').map(encodeURIComponent).join('/')}`;
let fileLink: string | null = null;
function catchFileLink() {
  const m = /^#\/(?:p\/[^/]+\/)?compile\/(.+)$/.exec(location.hash);
  fileLink = m ? m[1]!.split('/').map(decodeURIComponent).join('/') : null;
}
if (typeof window !== 'undefined') {
  catchFileLink();
  // registered when this module loads, before routes.tsx rewrites the hash
  window.addEventListener('hashchange', catchFileLink);
}
/** The file the last link asked for (until the next navigation). */
export const takeFileLink = (): string | null => fileLink;

/** "The draft has 2 errors; showing v3, the saved version." */
export function FallbackBanner({ n, errors }: { n?: number; errors: number }) {
  return (
    <div className="fb-callout fb-fallback" role="status">
      The draft has {errors} error{errors === 1 ? '' : 's'}, so it does not compile. Showing {n ? `v${n}, ` : ''}the saved version, until the errors are fixed.{' '}
      <button
        type="button"
        className="fb-link"
        onClick={() => {
          const st = editor().getState();
          st.navigate({ screen: 'workflow' });
          st.setUi({ drawer: true });
        }}
      >
        Show the errors
      </button>
    </div>
  );
}
