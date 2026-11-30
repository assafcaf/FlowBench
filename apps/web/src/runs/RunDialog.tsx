/**
 * Run a workflow (design-2 §1): the Run button in the workflow page's header and its one dialog.
 * The dialog runs the saved version, never the draft: pick a repository, and the server dry-runs
 * the six stages (compile, check, dress, commit, preflight, start) and writes nothing. When the run
 * would write to the repo, the files, the branch and the commit message are listed under the
 * stages, and the primary says what pressing it does ("Dress, commit and run"). Pressing it is the
 * confirm; the same rows then move live from the stream. A failure stops at its stage with the fix,
 * and the primary becomes Look again. The pure parts (labels, folds, row states) are exported.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { hasErrors, resolveTargets, validate } from '@flowbench/core';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { Button, Fold, Segmented } from '../ui/controls';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { currentWorkflow, useEditor } from '../store/editor';
import { useProjects } from '../store/projects';
import { useVersions } from '../store/versions';
import { href, runHref } from '../store/route';
import { useDraftChanges } from '../claude/draft';
import { compileDoc, KIT, shortHash } from '../preview/compile';
import { wfOf } from '../store/ops';
import { isStarted } from '../shell/wfTree';
import { Dialog } from './FileViewer';
import { addFolder, fixFolder, launch, newRepo, pickPlace, planLaunch, readFolders, removeFolder, RunsError, type LaunchPlan, type LaunchStage, type LaunchStep, type RunFolder, type StageState } from './api';
import { loadRuns, probeRuns, useRuns } from './store';
import './launch.css';

/* ───────── the Run button ───────── */

/** Why Run cannot run now, in words (undefined: it can). Checked in this order. */
export function runBlocker(o: { offline?: boolean; version?: { n: number; doc: WorkflowFile }; workflow: Slug }): string | undefined {
  if (o.offline) return 'Runs need the local app (npm run dev)';
  if (!o.version || !wfOf(o.version.doc, o.workflow)) return 'Save a version to run it';
  if (!isStarted(o.version.doc, o.workflow)) return 'Add a Trigger to run it';
  if (hasErrors(validate(o.version.doc))) return `v${o.version.n} has errors. Fix them and save a version`;
  return undefined;
}

/** The button's tooltip: what it runs (the saved version), and what a draft leaves out. */
export const runTitle = (n: number, draftChanges: number | undefined): string =>
  draftChanges === undefined
    ? `Runs v${n}, the saved version`
    : `Runs v${n}, the saved version. Your draft's ${draftChanges} change${draftChanges === 1 ? ' is' : 's are'} not in it.`;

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

/* ───────── pure parts of the dialog ───────── */

/** A folder row's one state (design-2 §1.2): glyph + words, and whether it can be picked. */
export interface FolderState {
  icon: IconName;
  text: string;
  ok: boolean;
  /** One press that clears the block: the button's label and what the server does. */
  fix?: { label: string; action: 'switch' | 'undress' | 'init' };
}

/** "2 runs open here" when unfinished runs are in the folder; each run has its own worktree, so a new one still starts. */
export const openNote = (f: Pick<RunFolder, 'open'>): string | undefined => (f.open ? `${f.open.count} run${f.open.count === 1 ? '' : 's'} open here` : undefined);

/** The checkout is on a branch fb.sh made for a run: the dress would commit onto that run. */
export const onRunBranch = (f: Pick<RunFolder, 'git'>): boolean => !!f.git?.branch?.startsWith('flowbench/');

export function folderState(f: RunFolder, harness: { name: string; hash?: string }): FolderState {
  if (f.git && !f.git.repo) return { icon: 'error', text: 'Not a git repository yet', ok: false, fix: { label: 'Make it a git repository', action: 'init' } };
  if (onRunBranch(f))
    return f.git.dirty
      ? { icon: 'error', text: `On the run branch ${f.git.branch}, with uncommitted changes · fix: commit or stash them, then check out your own branch`, ok: false }
      : { icon: 'error', text: `On the run branch ${f.git.branch} · a new run starts from your own branch`, ok: false, fix: { label: `Switch to ${f.git.base ?? 'main'}`, action: 'switch' } };
  const h = f.harness;
  const open = openNote(f);
  const ok = (icon: IconName, text: string): FolderState => ({ icon, text: open ? `${text} · ${open}` : text, ok: true });
  if (!h) return ok('add', 'Not dressed · will dress');
  if (h.name !== harness.name)
    return f.git?.dirty
      ? { icon: 'error', text: `Dressed with another harness “${h.name}”, with uncommitted changes · fix: commit or stash them, or remove it on Dress`, ok: false }
      : { icon: 'error', text: `Dressed with another harness “${h.name}”`, ok: false, fix: { label: `Remove “${h.name}”`, action: 'undress' } };
  if (harness.hash && h.hash === harness.hash) return ok('check', 'Dressed with this harness');
  return ok('retry', `Dressed with ${h.version} · will update`);
}

/** Why a new repository's name cannot be used (undefined: it can), as the server checks it. */
export function repoNameProblem(name: string, taken: string[] = []): string | undefined {
  const n = name.trim();
  if (!n) return 'Give it a name.';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(n) || /\.$/.test(n)) return 'Use letters, digits, dots, dashes or underscores.';
  if (taken.some((t) => t.toLowerCase() === n.toLowerCase())) return `${n} is already in the list.`;
  return undefined;
}

/** The settings the plan asks for that are still empty. */
export const settingsMissing = (plan: Pick<LaunchPlan, 'settings'> | undefined, values: Record<string, string>): string[] =>
  (plan?.settings ?? []).map((x) => x.name).filter((k) => !(values[k] ?? '').trim());

/** This project's recent repos first, then the ones that can be picked, each by name. */
export const folderOrder = (fs: RunFolder[], ok: (f: RunFolder) => boolean): RunFolder[] =>
  [...fs].sort((a, b) => Number(!!b.recent) - Number(!!a.recent) || Number(ok(b)) - Number(ok(a)) || a.name.localeCompare(b.name));

/** The primary's label says what pressing it does. */
export function primaryLabel(plan: Pick<LaunchPlan, 'ok' | 'files' | 'commit'> | undefined): string {
  if (!plan || !plan.ok) return 'Look again';
  if (plan.files.length) return 'Dress, commit and run';
  if (plan.commit) return 'Commit and run';
  return 'Run';
}

export const ACTION_WORD: Record<LaunchPlan['files'][number]['action'], string> = { create: 'New', update: 'Changed', merge: 'Merged', delete: 'Removed' };

/** The files the confirm lists: the first `max`, the rest folded under "and n more". */
export function fileFold<T>(files: T[], max = 8): { shown: T[]; more: T[] } {
  return files.length <= max ? { shown: files, more: [] } : { shown: files.slice(0, max), more: files.slice(max) };
}

/** The commit's paths the file list does not name (the lock, .flowbench/base/…). */
export const commitExtra = (plan: Pick<LaunchPlan, 'files' | 'commit'>): string[] => {
  const named = new Set(plan.files.map((f) => f.path));
  return (plan.commit?.paths ?? []).filter((p) => !named.has(p));
};

export const STAGE_WORD: Record<LaunchStage, string> = { compile: 'Compile', check: 'Check', dress: 'Dress', commit: 'Commit', preflight: 'Preflight', start: 'Start' };
export const STATE_SHOW: Record<StageState, { icon: IconName; word: string }> = {
  todo: { icon: 'todo', word: 'Not yet' },
  running: { icon: 'running', word: 'Running' },
  done: { icon: 'check', word: 'Done' },
  skip: { icon: 'blocked', word: 'Skipped' },
  failed: { icon: 'error', word: 'Failed' },
};

/**
 * The rows while a launch runs: the plan's stages start over (a skip stays a skip), what the
 * stream said replaces them stage by stage, and until a stage says it runs, the first one not
 * done is the running one (launch starts at once, and no spinner goes without its stage).
 */
export function liveSteps(plan: LaunchStep[], heard: LaunchStep[] | undefined): LaunchStep[] {
  const by = new Map((heard ?? []).map((s) => [s.stage, s]));
  const rows = plan.map((s) => by.get(s.stage) ?? { ...s, state: s.state === 'skip' ? ('skip' as const) : ('todo' as const) });
  if (!rows.some((s) => s.state === 'running' || s.state === 'failed')) {
    const i = rows.findIndex((s) => s.state === 'todo');
    if (i >= 0) rows[i] = { ...rows[i]!, state: 'running' };
  }
  return rows;
}

/** The workflow's commands in the saved version: "/<namespace><command>" for each started Trigger, with its inputs. */
export function commandsOf(doc: WorkflowFile, workflow: Slug): Array<{ command: string; name: string; inputs: Array<{ port: string; label: string }> }> {
  const ns = doc.harness.namespace ?? '';
  return (wfOf(doc, workflow)?.steps ?? []).flatMap((s) =>
    s.kind === 'trigger' && s.on !== 'called' ? [{ command: `/${ns}${s.command ?? s.id}`, name: s.name, inputs: (s.outputs ?? []).map((p) => ({ port: p.name, label: p.artifact ?? p.name })) }] : [],
  );
}

/* ───────── the dialog ───────── */

type Phase = 'plan' | 'launching' | 'failed';

export function StageRow({ s }: { s: LaunchStep }) {
  const show = STATE_SHOW[s.state];
  return (
    <li className={`x-stage is-${s.state}`} aria-label={`${STAGE_WORD[s.stage]}: ${show.word}. ${s.text}`}>
      <Icon name={show.icon} size={16} className={`x-g${s.state === 'running' ? ' is-pulse' : ''}`} />
      <span className="x-n">{STAGE_WORD[s.stage]}</span>
      <span className="x-txt">
        <span className="x-line">{s.text}</span>
        {s.state === 'failed' && (s.fix || s.link) ? (
          <span className="x-fix">
            {s.fix}
            {s.link === 'dress' ? (
              <>
                {' '}
                <a className="fb-link" href={href({ screen: 'export' })}>
                  Open Dress
                </a>
              </>
            ) : null}
          </span>
        ) : null}
        {s.output ? (
          <Fold title="Details">
            <pre className="x-pre">{s.output}</pre>
          </Fold>
        ) : null}
      </span>
      {/* the glyph says todo and done; the word is there when the state is news */}
      {s.state === 'running' || s.state === 'skip' || s.state === 'failed' ? <span className="x-w">{show.word}</span> : null}
    </li>
  );
}

export function Confirm({ plan }: { plan: LaunchPlan }) {
  const writes = plan.files.length > 0;
  const rows = writes ? plan.files.map((f) => ({ path: f.path, word: ACTION_WORD[f.action] })) : (plan.commit?.paths ?? []).map((path) => ({ path, word: '' }));
  const { shown, more } = fileFold(rows);
  const branch = plan.commit?.branch ?? plan.branch;
  // The commit also holds the harness's own bookkeeping (the lock, its base copies): folded under it.
  const extra = writes ? commitExtra(plan) : [];
  const row = (f: { path: string; word: string }) => (
    <li key={f.path}>
      {f.word ? <span className="x-act">{f.word}</span> : null}
      <span className="x-p">{f.path}</span>
    </li>
  );
  return (
    <section className="x-confirm" aria-label="What it writes">
      <p>
        {writes ? 'Writes these files in ' : 'Commits these files in '}
        <strong>{plan.folderName}</strong>
        {writes && plan.commit ? ' and commits them' : ''}
        {branch ? (
          <>
            {' on '}
            <strong>{branch}</strong>
          </>
        ) : null}
        :
      </p>
      <ul className="x-files">{shown.map(row)}</ul>
      {more.length ? (
        <Fold title={`and ${more.length} more`}>
          <ul className="x-files">{more.map(row)}</ul>
        </Fold>
      ) : null}
      {plan.commit ? <code className="x-msg">{plan.commit.message}</code> : null}
      {extra.length ? (
        <Fold title={`Also commits ${extra.length} FlowBench file${extra.length === 1 ? '' : 's'}`}>
          <ul className="x-files">{extra.map((path) => row({ path, word: '' }))}</ul>
        </Fold>
      ) : null}
    </section>
  );
}

export function RunDialog({ version, workflow, draftChanges, folder, onClose }: { version: { n: number; doc: WorkflowFile }; workflow: Slug; draftChanges?: number; folder?: string; onClose: () => void }) {
  const project = useProjects((r) => r.current);
  const doc = version.doc;
  const name = wfOf(doc, workflow)?.name ?? workflow;
  // The hash the folder rows compare with (the server compiles the same call itself to launch).
  const hash = useMemo(() => {
    try {
      return compileDoc(doc, KIT, resolveTargets(doc).map((t) => t.id)).tree?.hash;
    } catch {
      return undefined;
    }
  }, [doc]);
  const commands = useMemo(() => commandsOf(doc, workflow), [doc, workflow]);
  const [folders, setFolders] = useState<RunFolder[] | undefined>();
  const [canAdd, setCanAdd] = useState(false);
  const [place, setPlace] = useState<string | undefined>();
  /** The new-repository form, when open: its name and any error. */
  const [creating, setCreating] = useState<{ name: string; error?: string } | undefined>();
  const [adding, setAdding] = useState<'add' | 'place' | 'new' | undefined>();
  const [addNote, setAddNote] = useState<{ text: string; error?: boolean } | undefined>();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const [path, setPath] = useState<string | undefined>();
  const [cmd, setCmd] = useState(commands[0]?.command);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<LaunchPlan | undefined>();
  const [planning, setPlanning] = useState(false);
  const [phase, setPhase] = useState<Phase>('plan');
  const [failed, setFailed] = useState<LaunchStep[] | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const asked = useRef(0);
  const heard = useRuns((s) => (plan ? s.launches[plan.token] : undefined));
  const stateOf = (f: RunFolder) => folderState(f, { name: doc.harness.name, ...(hash ? { hash } : {}) });

  const [fixing, setFixing] = useState<string | undefined>();
  const [fixNote, setFixNote] = useState<{ path: string; text: string; error?: boolean } | undefined>();
  const reread = (want: string | undefined) =>
    readFolders(project).then(
      (r) => {
        const ok = (f: RunFolder) => folderState(f, { name: doc.harness.name, ...(hash ? { hash } : {}) }).ok;
        const sorted = folderOrder(r.folders, ok);
        setFolders(sorted);
        setCanAdd(!!r.canAdd);
        setPlace((p) => p ?? r.place);
        const next = (sorted.find((f) => f.path === want && ok(f)) ?? sorted.find((f) => f.recent && ok(f)))?.path;
        setPath(next);
        // a repo just added but blocked (not a git repo yet): its row is shown, its fix next to it
        if (want && !next) document.querySelector<HTMLElement>(`[data-folder="${CSS.escape(want)}"]`)?.scrollIntoView({ block: 'nearest' });
      },
      (e: Error) => setLoadErr(e.message),
    );
  useEffect(() => {
    void reread(folder);
    // Once, when the dialog opens.
  }, []);

  /** A blocked row's one fix: the server does it, then the rows are read again and the fixed repo is picked. */
  const fix = async (f: RunFolder, action: 'switch' | 'undress' | 'init' | 'remove') => {
    setFixing(f.path);
    setFixNote(undefined);
    try {
      const text = action === 'remove' ? await removeFolder(f.path) : await fixFolder(f.path, action);
      setFixNote({ path: f.path, text });
      await reread(action === 'remove' ? path : f.path);
    } catch (e) {
      setFixNote({ path: f.path, text: e instanceof RunsError ? e.message : 'That did not work.', error: true });
    } finally {
      setFixing(undefined);
    }
  };

  /** The server opens the computer's folder picker and waits for the person there. */
  const addExisting = async () => {
    setAdding('add');
    setAddNote(undefined);
    try {
      const r = await addFolder();
      if (r.path) {
        await reread(r.path);
        setFixNote({ path: r.path, text: r.text ?? 'Added.' });
      }
    } catch (e) {
      setAddNote({ text: e instanceof RunsError ? e.message : 'The folder could not be added.', error: true });
    } finally {
      setAdding(undefined);
    }
  };
  const changePlace = async () => {
    setAdding('place');
    try {
      const r = await pickPlace();
      if (r.path) setPlace(r.path);
    } catch (e) {
      setCreating((c) => c && { ...c, error: e instanceof RunsError ? e.message : 'The folder picker did not open.' });
    } finally {
      setAdding(undefined);
    }
  };
  const create = async () => {
    if (!creating || !place) return;
    const bad = repoNameProblem(creating.name, folders?.map((f) => f.name));
    if (bad) return setCreating({ ...creating, error: bad });
    setAdding('new');
    try {
      const r = await newRepo(creating.name.trim(), place);
      setCreating(undefined);
      await reread(r.path);
      setFixNote({ path: r.path, text: r.text });
    } catch (e) {
      setCreating({ ...creating, error: e instanceof RunsError ? e.message : 'The repository could not be made.' });
    } finally {
      setAdding(undefined);
    }
  };

  const look = async (folder: string | undefined = path) => {
    if (!folder) return;
    const n = ++asked.current;
    setPlanning(true);
    setNote(undefined);
    setFailed(undefined);
    setPhase('plan');
    try {
      const p = await planLaunch({ project, workflow, version: version.n, doc, folder });
      if (n === asked.current) setPlan(p);
    } catch (e) {
      if (n !== asked.current) return;
      setPlan(undefined);
      setNote(e instanceof RunsError ? e.message : 'The plan could not be made.');
    } finally {
      if (n === asked.current) setPlanning(false);
    }
  };
  useEffect(() => {
    setPlan(undefined);
    void look(path);
    // A new folder: a new plan.
  }, [path]);

  const command = commands.find((c) => c.command === cmd) ?? commands[0];
  const fields = plan && (!command || command.command === plan.command) ? plan.inputs.map((i) => ({ port: i.port, label: i.label })) : (command?.inputs ?? []);
  const missing = fields.filter((i) => !(inputs[i.port] ?? '').trim());
  const unset = settingsMissing(plan, settings);

  const go = async () => {
    if (!plan || !plan.ok || phase === 'failed') return void look();
    if (missing.length) return setNote(`Write ${missing.map((m) => m.label).join(', ')} first.`);
    if (unset.length) return setNote(`Fill in ${unset.join(', ')} first.`);
    setNote(undefined);
    setPhase('launching');
    try {
      const given = Object.fromEntries((plan.settings ?? []).map((x) => [x.name, (settings[x.name] ?? '').trim()]));
      const a = await launch({ token: plan.token, inputs, ...(command ? { command: command.command } : {}), ...(plan.settings?.length ? { settings: given } : {}) });
      if (a.ok) {
        void loadRuns();
        onClose();
        location.hash = runHref(a.rid, project);
        return;
      }
      if (a.plan) {
        // The repo changed since the plan: show the new one, to confirm again.
        setPlan(a.plan);
        setPhase('plan');
        setNote(a.error);
        return;
      }
      setFailed(a.steps);
      setNote(a.steps?.some((s) => s.state === 'failed') ? undefined : a.error);
      setPhase('failed');
    } catch (e) {
      setNote(e instanceof RunsError ? e.message : 'The run did not start.');
      setPhase('failed');
    }
  };

  const steps = !plan ? [] : phase === 'launching' ? liveSteps(plan.steps, heard) : phase === 'failed' ? (failed ?? liveSteps(plan.steps, heard).map((s) => (s.state === 'running' ? { ...s, state: 'failed' as const } : s))) : plan.steps;
  const label = phase === 'failed' || !plan ? 'Look again' : primaryLabel(plan);
  const writes = !!plan && plan.ok && phase === 'plan' && (plan.files.length > 0 || !!plan.commit);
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
          <Button kind="primary" disabled={!path || planning || phase === 'launching'} onClick={() => void go()}>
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
                    <button type="button" role="radio" aria-checked={on} disabled={!st.ok || phase === 'launching'} className={`x-folder${on ? ' is-on' : ''}${st.ok ? '' : ' is-no'}`} onClick={() => on || setPath(f.path)} title={f.path}>
                      <span className="x-n">
                        {f.name}
                        {f.recent ? <span className="x-rec">Recent</span> : null}
                      </span>
                      <span className="x-d">
                        <Icon name={st.icon} size={14} className="x-dg" />
                        {st.text}
                      </span>
                    </button>
                    {st.fix || said || (f.added && (on || !st.ok)) ? (
                      <div className="x-ffix">
                        {st.fix ? (
                          <Button disabled={!!fixing || phase === 'launching'} onClick={() => void fix(f, st.fix!.action)}>
                            {fixing === f.path ? 'Working…' : st.fix.label}
                          </Button>
                        ) : null}
                        {said ? (
                          <span className={said.error ? 'x-err' : 'x-quiet'} role={said.error ? 'alert' : 'status'}>
                            {said.error ? <Icon name="error" size={14} /> : null} {said.text}
                          </span>
                        ) : null}
                        {f.added && (on || !st.ok) ? (
                          <Button kind="quiet" size="md" className="x-rm" disabled={!!fixing || phase === 'launching'} title={`Take ${f.name} off this list. Its folder stays as it is.`} onClick={() => void fix(f, 'remove')}>
                            Remove from list
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="x-quiet">No repositories this app may use yet.</p>
          )}
          {!canAdd ? (
            <p className="x-foot">
              Add a repo: start the app with <code>FLOWBENCH_READ_DIRS</code> including it.
            </p>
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
                  placeholder="Name"
                  spellCheck={false}
                  aria-invalid={!!creating.error}
                  disabled={adding === 'new'}
                  onChange={(e) => setCreating({ name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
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
              <p className="x-quiet x-cap">A new folder with git on main, a README and a first commit.</p>
              {creating.error ? (
                <p className="x-err" role="alert">
                  <Icon name="error" size={14} /> {creating.error}
                </p>
              ) : null}
              <div className="x-newacts">
                <Button size="md" onClick={() => setCreating(undefined)} disabled={adding === 'new'}>
                  Cancel
                </Button>
                <Button size="md" type="submit" disabled={!place || !creating.name.trim() || !!adding}>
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
            The harness needs {plan.settings.length === 1 ? 'this value' : 'these values'} for {plan.folderName}. Saved in <code>.flowbench/config.env</code> and committed before the run.
          </p>
          {plan.settings.map((x) => (
            <label key={x.name} className="x-set">
              <span className="x-k">{x.name}</span>
              {x.description ? <span className="x-quiet x-cap">{x.description}</span> : null}
              <input className="fb-input" spellCheck={false} value={settings[x.name] ?? ''} onChange={(e) => setSettings({ ...settings, [x.name]: e.target.value })} />
            </label>
          ))}
        </fieldset>
      ) : null}
      {path ? (
        <section className="x-plan" aria-label="What will happen" aria-busy={planning || phase === 'launching'}>
          <div className="x-l">What will happen</div>
          {planning && !plan ? (
            <p className="x-quiet">Looking at {folders?.find((f) => f.path === path)?.name ?? 'the repository'}…</p>
          ) : (
            <ol className="x-stages">
              {steps.map((s) => (
                <StageRow key={s.stage} s={s} />
              ))}
            </ol>
          )}
        </section>
      ) : null}
      {writes && plan ? <Confirm plan={plan} /> : null}
      {note ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {note}
        </p>
      ) : null}
    </Dialog>
  );
}
