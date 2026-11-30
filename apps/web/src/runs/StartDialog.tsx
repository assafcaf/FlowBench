/**
 * Start a run (design §4): pick a dressed folder (undressed ones say so and cannot be picked),
 * a command when the folder has two or more, write each input, Start run. Errors show inline in
 * words, with the server's output folded under Details. On success it goes to the run.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, Fold, Segmented } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { listFolders, RunsError, startRun, type RunFolder } from './api';
import { Dialog } from './FileViewer';
import { runHref } from '../store/route';
import { loadRuns } from './store';

/** Dressed folders first (by name), then the rest. */
export const folderOrder = (fs: RunFolder[]): RunFolder[] => [...fs].sort((a, b) => Number(b.dressed && b.commands.length > 0) - Number(a.dressed && a.commands.length > 0) || a.name.localeCompare(b.name));

/** A folder can be picked when it is dressed and has a command to run. */
export const canRun = (f: RunFolder): boolean => f.dressed && f.commands.length > 0;

export function StartDialog({ onClose }: { onClose: () => void }) {
  const [folders, setFolders] = useState<RunFolder[] | undefined>();
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const [path, setPath] = useState<string | undefined>();
  const [cmd, setCmd] = useState<string | undefined>();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [err, setErr] = useState<{ text: string; output?: string } | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listFolders().then(
      (fs) => {
        const sorted = folderOrder(fs);
        setFolders(sorted);
        setPath(sorted.find(canRun)?.path);
      },
      (e: Error) => setLoadErr(e.message),
    );
  }, []);

  const folder = folders?.find((f) => f.path === path);
  const command = folder?.commands.find((c) => c.command === cmd) ?? folder?.commands[0];
  const pick = (p: string) => {
    if (p === path) return;
    setPath(p);
    setCmd(undefined);
    setInputs({});
    setErr(undefined);
  };
  const missing = useMemo(() => (command?.inputs ?? []).filter((i) => !(inputs[i.port] ?? '').trim()), [command, inputs]);

  const start = async () => {
    if (!folder || !command) return;
    if (missing.length) return setErr({ text: `Write ${missing.map((m) => m.label).join(', ')} first.` });
    setBusy(true);
    setErr(undefined);
    try {
      const rid = await startRun({ folder: folder.path, command: command.command, inputs });
      void loadRuns();
      onClose();
      location.hash = runHref(rid);
    } catch (e) {
      setErr(e instanceof RunsError ? { text: e.message, ...(e.output ? { output: e.output } : {}) } : { text: 'The run did not start.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Start a run"
      onClose={onClose}
      className="fb-start"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={!command || busy} onClick={() => void start()}>
            {busy ? 'Starting…' : 'Start run'}
          </Button>
        </>
      }
    >
      {loadErr ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {loadErr}
        </p>
      ) : !folders ? (
        <p className="x-quiet">Reading folders…</p>
      ) : !folders.length ? (
        <p className="x-quiet">No folders to run in. Add a dressed folder to FLOWBENCH_READ_DIRS and restart npm run dev.</p>
      ) : (
        <>
          <div className="x-l" id="fb-start-folder">
            Folder
          </div>
          <div className="x-folders" role="radiogroup" aria-labelledby="fb-start-folder">
            {folders.map((f) => {
              const ok = canRun(f);
              const on = f.path === path;
              return (
                <button key={f.path} type="button" role="radio" aria-checked={on} disabled={!ok} className={`x-folder${on ? ' is-on' : ''}`} onClick={() => pick(f.path)} title={f.path}>
                  <Icon name="folder" size={16} className="x-g" />
                  <span className="x-n">{f.name}</span>
                  <span className="x-d">{!f.dressed ? 'Not dressed' : !f.commands.length ? 'No workflow to run' : f.harness ? `${f.harness.name} ${f.harness.version}` : ''}</span>
                  {on ? <Icon name="check" size={14} className="x-ok" /> : null}
                </button>
              );
            })}
          </div>
          {folder && folder.commands.length > 1 ? (
            <div className="x-row">
              <span className="x-l">Workflow</span>
              <Segmented label="Workflow" value={command?.command ?? ''} options={folder.commands.map((c) => ({ value: c.command, label: c.workflowName, title: c.command }))} onChange={(v) => setCmd(v)} />
            </div>
          ) : null}
          {command?.inputs.map((i) => (
            <label key={i.port} className="x-input">
              <span className="x-l">{i.label}</span>
              <textarea className="fb-input fb-area" rows={4} value={inputs[i.port] ?? ''} onChange={(e) => setInputs({ ...inputs, [i.port]: e.target.value })} />
            </label>
          ))}
          {command && !command.inputs.length ? <p className="x-quiet">{command.workflowName} takes no input.</p> : null}
        </>
      )}
      {err ? (
        <div className="x-errbox" role="alert">
          <p className="x-err">
            <Icon name="error" size={14} /> {err.text}
          </p>
          {err.output ? (
            <Fold title="Details">
              <pre className="x-pre">{err.output}</pre>
            </Fold>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
