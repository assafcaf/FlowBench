/**
 * Adding a repository from the Run dialog where the server has a repositories folder (ADR-0044):
 * clone a public https address, or make a new repository, in that folder. Works wherever the page
 * reaches the Gateway (containers, a server). Clones under way and failed ones are listed under the
 * repositories until they finish or are dismissed.
 */
import { repoNameProblem } from '@flowbench/contracts';
import type { RepoClone } from '@flowbench/schema';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import type { Adder } from './useFolders';

export function AddInFolder({
  into,
  taken,
  clones,
  adder,
  setAdder,
  busy,
  locked,
  addNote,
  onAdd,
  onDismiss,
}: {
  into: string;
  /** The repositories already there: a name one of them has is refused as you type. */
  taken: string[];
  clones: RepoClone[];
  adder: Adder | undefined;
  setAdder: (a: Adder | undefined) => void;
  busy: boolean;
  locked: boolean;
  addNote: { text: string; error?: boolean } | undefined;
  onAdd: () => void;
  onDismiss: (name: string) => void;
}) {
  const sep = into.includes('\\') ? '\\' : '/';
  // The server's own name rule, checked as you type (an empty clone name means "from the address").
  const typed = adder && adder.name.trim() ? repoNameProblem(adder.name, taken) : undefined;
  const msg = adder?.error ?? typed;
  return (
    <>
      {clones.length ? (
        <ul className="x-clones" aria-label="Repositories being cloned">
          {clones.map((c) => (
            <li key={c.name} className={c.state === 'failed' ? 'x-err' : 'x-quiet'} role={c.state === 'failed' ? 'alert' : 'status'} title={c.url}>
              <Icon name={c.state === 'failed' ? 'error' : 'download'} size={14} />
              <span>
                {c.state === 'failed' ? `${c.name} was not cloned. ${c.error ?? ''}` : `Cloning ${c.name}…`}
              </span>
              {c.state === 'failed' ? (
                <Button kind="quiet" size="md" aria-label={`Dismiss ${c.name}`} onClick={() => onDismiss(c.name)}>
                  <Icon name="close" size={14} />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {adder ? (
        <form
          className="x-new"
          aria-label={adder.kind === 'clone' ? 'Clone a repository' : 'New repository'}
          onSubmit={(e) => {
            e.preventDefault();
            onAdd();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // closes the form, not the dialog around it
              e.stopPropagation();
              e.preventDefault();
              setAdder(undefined);
            }
          }}
        >
          {adder.kind === 'clone' ? (
            <label className="x-newname">
              <span className="x-l">Clone a repository</span>
              <input className="fb-input" autoFocus value={adder.url} spellCheck={false} aria-invalid={!!adder.error} disabled={busy} onChange={(e) => setAdder({ ...adder, url: e.target.value, error: undefined })} />
              <span className="fb-hint">e.g. https://github.com/owner/repo.git</span>
            </label>
          ) : null}
          <label className="x-newname">
            <span className="x-l">{adder.kind === 'clone' ? 'Folder name' : 'New repository'}</span>
            <input className="fb-input" autoFocus={adder.kind === 'new'} value={adder.name} spellCheck={false} aria-invalid={!!adder.error} disabled={busy} onChange={(e) => setAdder({ ...adder, name: e.target.value, error: undefined })} />
            {adder.kind === 'clone' ? <span className="fb-hint">Empty: the name in the address.</span> : null}
          </label>
          <div className="x-where">
            <Icon name="folder" size={14} />
            <span className="x-path" title={into}>
              {into}
              {adder.name.trim() ? <strong>{sep + adder.name.trim()}</strong> : null}
            </span>
          </div>
          {/* one reserved line: what it makes, or why the name cannot be used (no jump as you type) */}
          <p className={msg ? 'x-err x-cap' : 'x-quiet x-cap'} aria-live="polite">
            {msg ? (
              <>
                <Icon name="error" size={14} /> {msg}
              </>
            ) : adder.kind === 'clone' ? (
              'A public repository, cloned into FlowBench\'s repositories folder.'
            ) : (
              'A new folder there, with git on main, a README and a first commit.'
            )}
          </p>
          <div className="x-newacts">
            <Button size="md" onClick={() => setAdder(undefined)} disabled={busy}>
              Cancel
            </Button>
            <Button size="md" type="submit" disabled={busy || !!typed || (adder.kind === 'clone' ? !adder.url.trim() : !adder.name.trim())}>
              {busy ? (adder.kind === 'clone' ? 'Starting…' : 'Creating…') : adder.kind === 'clone' ? 'Clone' : 'Create'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="x-add">
          <Button kind="quiet" size="md" disabled={busy || locked} onClick={() => setAdder({ kind: 'clone', url: '', name: '' })} title="Clone a public repository from its https address">
            <Icon name="download" size={14} /> Clone a repository…
          </Button>
          <Button kind="quiet" size="md" disabled={busy || locked} onClick={() => setAdder({ kind: 'new', url: '', name: '' })}>
            <Icon name="add" size={14} /> New repository…
          </Button>
          {addNote ? (
            <span className={addNote.error ? 'x-err' : 'x-quiet'} role={addNote.error ? 'alert' : 'status'}>
              {addNote.error ? <Icon name="error" size={14} /> : null} {addNote.text}
            </span>
          ) : null}
        </div>
      )}
    </>
  );
}
