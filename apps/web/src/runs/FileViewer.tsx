/** A run file, read only: Markdown rendered, other text in mono (design §4.3 Files). Also the
 *  small dialog frame the runs screens share (Start a run, Abandon). */
import { naturally } from './present';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { readRunFile, type RunFile } from './api';
import { size } from './words';

/** A modal dialog: title, body, actions; Escape and a click outside close it. */
export function Dialog({ title, onClose, children, actions, wide, className }: { title: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean; className?: string }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-autofocus], textarea, input:not([type="radio"]), button:not([data-close])')?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('keydown', esc);
      back?.focus?.();
    };
  }, []);
  return (
    <div className="fb-overlay fb-rdlg-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={['fb-rdlg', wide ? 'is-wide' : '', className ?? ''].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}>
        <header>
          <h2 id={`${id}-t`}>{title}</h2>
          <Button kind="quiet" icon aria-label="Close" data-close onClick={onClose}>
            <Icon name="close" size={16} />
          </Button>
        </header>
        <div className="x-body">{children}</div>
        {actions ? <footer>{actions}</footer> : null}
      </div>
    </div>
  );
}

/** A folder's files as a list: each opens in the viewer. */
export function FolderList({ files, onOpen, label }: { files: Array<{ path: string; size: number }>; onOpen: (path: string) => void; label: string }) {
  if (!files.length) return <p className="x-quiet">The folder is empty.</p>;
  return (
    <ul className="fb-rfolder" aria-label={label}>
      {[...files].sort((a, b) => naturally(a.path, b.path)).map((f) => (
        <li key={f.path}>
          <button type="button" className="fb-link" onClick={() => onOpen(f.path)} title={f.path}>
            <Icon name="file" size={14} /> {f.path.split('/').pop()}
          </button>
          <span className="x-s">{size(f.size)}</span>
        </li>
      ))}
    </ul>
  );
}

export const isMarkdown = (path: string): boolean => /\.(md|markdown)$/i.test(path);

/** A file's text: Markdown rendered, anything else in mono. */
export const FileText = ({ path, text }: { path: string; text: string }) => (isMarkdown(path) ? <Markdown text={text} /> : <pre className="x-pre">{text}</pre>);

/** The viewer. A folder lists its files; picking one opens it here (`onOpen`). */
export function FileViewer({ rid, path, onOpen, onClose }: { rid: string; path: string; onOpen: (path: string) => void; onClose: () => void }) {
  const [file, setFile] = useState<RunFile | undefined>();
  const [err, setErr] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    setFile(undefined);
    setErr(undefined);
    readRunFile(rid, path).then(
      (t) => live && setFile(t),
      (e: Error) => live && setErr(e.message),
    );
    return () => {
      live = false;
    };
  }, [rid, path]);
  const name = path.replace(/\/$/, '').split('/').pop() ?? path;
  return (
    <Dialog title={name} onClose={onClose} wide className="fb-fview">
      <p className="x-path">{path}</p>
      {err ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {err}
        </p>
      ) : file === undefined ? (
        <p className="x-quiet">Reading…</p>
      ) : file.dir ? (
        <FolderList files={file.files} onOpen={onOpen} label={`Files in ${name}`} />
      ) : (
        <FileText path={path} text={file.text} />
      )}
    </Dialog>
  );
}
