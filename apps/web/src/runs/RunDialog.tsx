/**
 * Run a workflow (design-2 §1, ADR-0048): the Run button in the workflow page's header and its one
 * dialog. The dialog runs the saved version, never the draft: pick a repository, and the server
 * plans the four stages (compile, agents ready, check through the Gateway's preflight, start). Nothing is ever
 * written to the repository: the run starts from its branch's commit on a branch of its own, with
 * the harness laid there. Pressing Run is the confirm; the same rows then move live from the stream.
 * A failure stops at its stage with its fix and the button that does it (QA P5-4), and the primary
 * becomes Look again. The pure parts (labels, row states) are in dialogModel.ts. "Start from"
 * (ADR-0059 item 6) picks the commit the run starts from: the folder's checked-out branch (the
 * default), another of its branches, or a past run's last commit.
 */
import { useEffect, useMemo, useState } from 'react';
import { resolveTargets } from '@flowbench/core';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { Button, Segmented } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { currentWorkflow, useEditor } from '../store/editor';
import { republishVersion, useProjects } from '../store/projects';
import { draftToFix, useVersions } from '../store/versions';
import { href, runHref } from '../store/route';
import { useDraftChanges } from '../claude/draft';
import { compileDoc, KIT, shortHash } from '../preview/compile';
import { wfOf } from '../store/ops';
import { Dialog } from './FileViewer';
import { ACT_LABEL, commandsOf, pendingSteps, primaryLabel, repoNameProblem, runBlocker, runTitle, settingsMissing, startFromOf, startRunsOf, startsFromText } from './dialogModel';
import { rowTitle } from './history';
import { usePending } from '../shell/pending';
import { CredentialList, DialogNote, PushRow, Said, StageRow, TrialsRow } from './LaunchRows';
import type { LaunchAct } from './api';
import { useFolders } from './useFolders';
import { AddInFolder } from './AddInFolder';
import { useLaunchPlan } from './useLaunchPlan';
import { loadRuns, probeRuns, useRuns } from './store';
import './launch.css';
import { SettingField, settingValue } from './SettingField';

/* ───────── the Run button ───────── */

/** Run, in the workflow page's header: the primary without a draft, a plain button beside Save version with one. */
export function RunButton({ primary }: { primary: boolean }) {
  const v = useVersions()[0];
  const workflow = useEditor(currentWorkflow);
  const drafting = useEditor((s) => !!s.draft);
  const changes = useDraftChanges();
  const offline = useRuns((s) => s.offline);
  const [open, setOpen] = useState(false);
  useEffect(() => probeRuns(), []);
  const blocked = runBlocker({ offline, version: v, workflow });
  return (
    <>
      <Button kind={primary ? 'primary' : undefined} disabled={!!blocked} title={blocked ?? (v ? runTitle(v.n, drafting ? changes : undefined) : undefined)} onClick={() => setOpen(true)}>
        Run
      </Button>
      {open && v && !blocked ? <RunDialog version={v} workflow={workflow} draftChanges={drafting ? changes : undefined} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/* ───────── the dialog ───────── */

export function RunDialog({ version, workflow, draftChanges, folder, onClose }: { version: { n: number; doc: WorkflowFile }; workflow: Slug; draftChanges?: number; folder?: string; onClose: () => void }) {
  const project = useProjects((r) => r.current);
  const doc = version.doc;
  const name = wfOf(doc, workflow)?.name ?? workflow;
  // The version's harness hash, shown in the title before the plan answers (the server compiles the same call).
  const hash = useMemo(() => {
    try {
      return compileDoc(doc, KIT, resolveTargets(doc).map((t) => t.id)).tree?.hash;
    } catch {
      return undefined;
    }
  }, [doc]);
  const commands = useMemo(() => commandsOf(doc, workflow), [doc, workflow]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [cmd, setCmd] = useState(commands[0]?.command);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  // ADR-0048 amendment 5: the push credential the person grants; none until they pick one
  const [pushAs, setPushAs] = useState<string | undefined>(undefined);
  // ADR-0069: how many times to run the version from this one start (1 = a single run)
  const [times, setTimes] = useState(1);
  const { lookAgain, picks, folders, ready, choose, canAdd, addHow, place, creating, setCreating, adding, addNote, loadErr, path, fixing, fixNote, stateOf, fix, addExisting, changePlace, create, into, clones, adder, setAdder, addIn, dismiss } = useFolders({ project, ...(folder ? { folder } : {}) });
  // the server's name rule for a new repository, checked as you type
  const taken = useMemo(() => (folders ?? []).map((f) => f.name), [folders]);
  const creatingTyped = creating?.name.trim() ? repoNameProblem(creating.name, taken) : undefined;
  const creatingMsg = creating?.error ?? creatingTyped;
  // QA P16-3: while an update waits, Check stops with its line and Start stays off
  const waiting = usePending();
  // ADR-0059 item 6: '' = the checked-out branch, 'b:<branch>', 'r:<run>'; a new repo pick starts over
  const [fromKey, setFromKey] = useState('');
  useEffect(() => setFromKey(''), [path]);
  const pastRuns = useRuns((s) => s.runs);
  const startRuns = useMemo(() => startRunsOf(pastRuns, path), [pastRuns, path]);
  const from = startFromOf(fromKey);
  const { plan, planning, phase, note, setNote, look, start, steps: planned, replaceFiles } = useLaunchPlan({
    project,
    workflow,
    version,
    // FLOW-76: the plan waits for the picked row's git only
    path: ready,
    from,
    picks,
    onStarted: (rid) => {
      void loadRuns();
      onClose();
      location.hash = runHref(rid, project);
    },
  });

  /** The action a fix or a note names (QA P5-4): plan again, plan on the workflow's files, or open where it is fixed. */
  const act = (a: LaunchAct) => {
    if (a === 'look') return void look();
    if (a === 'replace') return void replaceFiles();
    if (a === 'republish') return void again();
    // ADR-0058, P7-2: the version opens as a draft to fix (a draft already open stays as it is)
    if (a === 'draft') draftToFix(version.n);
    onClose();
    location.hash = a === 'settings' ? href({ screen: 'settings' }) : href({ screen: 'workflow', workflow }, project);
  };

  // ADR-0058, P7-2: the version published again as the next one; the dialog then runs that one, so Check plans again
  const latest = useVersions()[0]?.n ?? version.n;
  const [publishing, setPublishing] = useState(false);
  const again = async () => {
    setPublishing(true);
    try {
      const v = await republishVersion(version.n);
      setNote({ text: `Published again as v${String(v.n)}, the same workflow built by today's compiler.` });
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : `v${String(version.n)} was not published again.`, act: 'look' });
    } finally {
      setPublishing(false);
    }
  };

  const steps = phase === 'launching' ? planned : pendingSteps(planned, waiting);
  const command = commands.find((c) => c.command === cmd) ?? commands[0];
  const fields = plan && (!command || command.command === plan.command) ? plan.inputs.map((i) => ({ port: i.port, label: i.label })) : (command?.inputs ?? []);
  const missing = fields.filter((i) => !(inputs[i.port] ?? '').trim());
  const unset = settingsMissing(plan, settings);

  const go = async () => {
    if (waiting !== undefined) return;
    if (!plan || !plan.ok || phase === 'failed') return void look();
    // the fields to fill are right above: the note names them, they are the action
    if (missing.length) return setNote({ text: `Write ${missing.map((m) => m.label).join(', ')} first.` });
    if (unset.length) return setNote({ text: `Fill in ${unset.join(', ')} first.` });
    const given = Object.fromEntries((plan.settings ?? []).map((x) => [x.name, settingValue(x, settings)]));
    const grant = pushAs !== undefined && plan.push?.secrets.some((x) => x.name === pushAs) ? pushAs : undefined;
    await start(plan, { inputs, ...(command ? { command: command.command } : {}), ...(plan.settings?.length ? { settings: given } : {}), ...(grant !== undefined ? { push: grant } : {}), ...(times > 1 ? { trials: times } : {}) });
  };

  const label = phase === 'failed' || !plan ? 'Look again' : primaryLabel(plan);
  const sub = [`v${version.n}`, `${doc.harness.name} ${doc.harness.version}`, plan?.harness.hash ? `#${shortHash(plan.harness.hash)}` : hash ? `#${shortHash(hash)}` : ''].filter(Boolean).join(' · ');

  return (
    <Dialog
      title={
        <>
          Run {name}
          <span className="x-sub">{sub}</span>
        </>
      }
      onClose={onClose}
      className="fb-launch"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={!ready || planning || phase === 'launching' || waiting !== undefined} title={waiting} onClick={() => void go()}>
            {label}
          </Button>
        </>
      }
    >
      {draftChanges !== undefined ? (
        <p className="x-quiet">
          Runs v{version.n}, the saved version. Your draft's {draftChanges} change{draftChanges === 1 ? ' is' : 's are'} not in it.
        </p>
      ) : null}
      <div className="x-l" id="fb-launch-repo">
        Repository
      </div>
      {loadErr ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {loadErr}
        </p>
      ) : !folders ? (
        <p className="x-quiet">Reading repositories…</p>
      ) : (
        <>
          {folders.length ? (
            <div className="x-folders" role="radiogroup" aria-labelledby="fb-launch-repo">
              {folders.map((f) => {
                const st = stateOf(f);
                const on = f.path === path;
                const said = fixNote?.path === f.path ? fixNote : undefined;
                return (
                  <div key={f.path} className="x-fwrap" data-folder={f.path}>
                    <button type="button" role="radio" aria-checked={on} disabled={!st.ok || phase === 'launching'} className={`x-folder${on ? ' is-on' : ''}${st.ok ? '' : ' is-no'}`} aria-busy={st.checking ? true : undefined} onClick={() => (on ? void look() : choose(f.path))} title={f.shown ?? f.path}>
                      <span className="x-n">
                        {f.name}
                        {f.recent ? <span className="x-rec">Recent</span> : null}
                      </span>
                      <span className="x-d">
                        <Icon name={st.icon} size={14} className="x-dg" />
                        {st.text}
                      </span>
                    </button>
                    {f.added && (on || !st.ok) ? (
                      <div className="x-ffix">
                        <Button kind="quiet" size="md" className="x-rm" disabled={!!fixing || phase === 'launching'} aria-label={`Remove ${f.name} from this list`} title={`Take ${f.name} off this list. Its folder stays as it is.`} onClick={() => void fix(f)}>
                          <Icon name="close" size={14} />
                        </Button>
                      </div>
                    ) : null}
                    {st.fix ? (
                      <p className="x-said x-quiet" data-act={st.fix.act}>
                        {st.fix.text}{' '}
                        <Button size="md" data-act={st.fix.act} disabled={phase === 'launching'} onClick={() => void lookAgain()}>
                          {ACT_LABEL[st.fix.act]}
                        </Button>
                      </p>
                    ) : null}
                    {said ? (
                      <p className={`x-said ${said.error ? 'x-err' : 'x-quiet'}`} role={said.error ? 'alert' : 'status'}>
                        {said.error ? <Icon name="error" size={14} /> : null} <Said text={said.text} />
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="x-quiet">No repositories this app may use yet.</p>
          )}
          {into !== undefined ? (
            <AddInFolder into={into} taken={taken} clones={clones} adder={adder} setAdder={setAdder} busy={!!adding} locked={phase === 'launching'} addNote={addNote} onAdd={() => void addIn()} onDismiss={(n) => void dismiss(n)} />
          ) : !canAdd ? (
            <p className="x-foot">{addHow ?? 'This server cannot add a repository from here.'}</p>
          ) : creating ? (
            <form
              className="x-new"
              aria-label="New repository"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <label className="x-newname">
                <span className="x-l">New repository</span>
                <input
                  className="fb-input"
                  autoFocus
                  value={creating.name}
                  spellCheck={false}
                  aria-invalid={!!creating.error}
                  disabled={adding === 'new'}
                  onChange={(e) => setCreating({ name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      // closes the name field, not the dialog
                      e.stopPropagation();
                      e.preventDefault();
                      setCreating(undefined);
                    }
                  }}
                />
              </label>
              <div className="x-where">
                <Icon name="folder" size={14} />
                <span className="x-path" title={place}>
                  {place ? (
                    <>
                      {place}
                      {creating.name.trim() ? <strong>{(place.includes('\\') ? '\\' : '/') + creating.name.trim()}</strong> : null}
                    </>
                  ) : (
                    'Choose where it goes'
                  )}
                </span>
                <Button kind="quiet" size="md" disabled={!!adding} onClick={() => void changePlace()}>
                  {adding === 'place' ? 'Choose on your computer…' : place ? 'Change…' : 'Choose…'}
                </Button>
              </div>
              <p className={creatingMsg ? 'x-err x-cap' : 'x-quiet x-cap'} aria-live="polite">
                {creatingMsg ? (
                  <>
                    <Icon name="error" size={14} /> {creatingMsg}
                  </>
                ) : (
                  'A new folder with git on main, a README and a first commit.'
                )}
              </p>
              <div className="x-newacts">
                <Button size="md" onClick={() => setCreating(undefined)} disabled={adding === 'new'}>
                  Cancel
                </Button>
                <Button size="md" type="submit" disabled={!place || !creating.name.trim() || !!creatingTyped || !!adding}>
                  {adding === 'new' ? 'Creating…' : 'Create'}
                </Button>
              </div>
            </form>
          ) : (
            <div className="x-add">
              <Button kind="quiet" size="md" disabled={!!adding || phase === 'launching'} onClick={() => void addExisting()} title="Pick a folder on your computer">
                <Icon name="folderOpen" size={14} /> {adding === 'add' ? 'Choose on your computer…' : 'Add a folder…'}
              </Button>
              <Button kind="quiet" size="md" disabled={!!adding || phase === 'launching'} onClick={() => setCreating({ name: '' })}>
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
      )}
      {path && plan && ((plan.branches?.length ?? 0) > 1 || startRuns.length > 0 || fromKey !== '') ? (
        <label className="x-row">
          <span className="x-l">Start from</span>
          <select className="fb-input" aria-label="Start from" value={fromKey} disabled={phase === 'launching'} onChange={(e) => setFromKey(e.target.value)}>
            <option value="">{plan.branch ? `${plan.branch} (checked out)` : 'What is checked out'}</option>
            {(plan.branches ?? [])
              .filter((b) => b !== plan.branch)
              .map((b) => (
                <option key={b} value={`b:${b}`}>
                  {b}
                </option>
              ))}
            {startRuns.map((r) => (
              <option key={r.rid} value={`r:${r.rid}`}>
                {rowTitle(r)}'s last commit
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {path && plan?.startsFrom ? (
        <p className="x-quiet x-starts" data-starts>
          {startsFromText(plan.startsFrom)}
        </p>
      ) : null}
      {commands.length > 1 ? (
        <div className="x-row">
          <span className="x-l">Command</span>
          <Segmented label="Command" value={command?.command ?? ''} options={commands.map((c) => ({ value: c.command, label: c.name, title: c.command }))} onChange={(v) => setCmd(v)} />
        </div>
      ) : null}
      {path
        ? fields.map((i) => (
            <label key={i.port} className="x-input">
              <span className="x-l">{i.label}</span>
              <textarea className="fb-input fb-area" rows={3} value={inputs[i.port] ?? ''} disabled={phase === 'launching'} onChange={(e) => setInputs({ ...inputs, [i.port]: e.target.value })} />
            </label>
          ))
        : null}
      {path && plan?.settings?.length && phase !== 'failed' ? (
        <fieldset className="x-settings" disabled={phase === 'launching'}>
          <legend className="x-l">Repo settings</legend>
          <p className="x-quiet x-cap">
            The workflow needs {plan.settings.length === 1 ? 'this value' : 'these values'} for {plan.folderName}. {plan.settings.length === 1 ? 'It goes' : 'They go'} with the run; your repository is not changed.
          </p>
          {plan.settings.map((x) => (
            <SettingField key={x.name} x={x} value={settings} onChange={(v) => setSettings({ ...settings, [x.name]: v })} />
          ))}
        </fieldset>
      ) : null}
      {path ? (
        <section className="x-plan" aria-label="What will happen" aria-busy={planning || phase === 'launching'}>
          <div className="x-l">What will happen</div>
          {path !== ready || (planning && !plan && waiting === undefined) ? (
            <p className="x-quiet">Looking at {folders?.find((f) => f.path === path)?.name ?? 'the repository'}…</p>
          ) : (
            <ol className="x-stages">
              {steps.map((s) => (
                <StageRow key={s.stage} s={s} labels={{ republish: `Publish again as v${String(latest + 1)}` }} {...(phase !== 'launching' ? { onAct: act, busy: planning || publishing } : {})} />
              ))}
            </ol>
          )}
          {plan?.credentials ? <CredentialList credentials={plan.credentials} /> : null}
          {plan ? <TrialsRow times={times} onChange={setTimes} disabled={phase === 'launching'} /> : null}
          {plan ? <PushRow push={plan.push} secret={pushAs !== undefined && plan.push?.secrets.some((x) => x.name === pushAs) ? pushAs : undefined} onPick={setPushAs} disabled={phase === 'launching'} /> : null}
        </section>
      ) : null}
      {note ? <DialogNote note={note} onAct={act} busy={planning} /> : null}
    </Dialog>
  );
}
