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

/** "ship 0.1.0 · v1 · #fc898229" (or "· draft on v1"); the hash copies on click. */
export function HarnessId({ id, className = '' }: { id: HarnessIdentity; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={`fb-hid ${className}`}>
      <span className="x-name">{id.name}</span>
      <span className="x-ver" title="Harness version: written into the harness and a dressed repo's lock">
        {id.version}
      </span>
      {id.n ? (
        <span className={`x-pv${id.drafting ? ' is-draft' : ''}`} title={id.drafting ? `Not saved: the open draft on top of project version v${id.n}` : `Project version v${id.n}`}>
          {id.drafting ? `draft on v${id.n}` : `v${id.n}`}
        </span>
      ) : null}
      <button
        type="button"
        className="x-hash"
        title={`Tree hash ${id.hash}. Click to copy. The zip, the CLI's compile and a dressed repo's lock carry this exact hash.`}
        onClick={() => {
          void navigator.clipboard?.writeText(id.hash).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        #{shortHash(id.hash)}
        {copied ? <span className="x-ok"> <Icon name="check" size={12} /> copied</span> : null}
      </button>
    </span>
  );
}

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
