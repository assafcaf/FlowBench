/**
 * One run (`#/runs/<rid>`, design §4). Top to bottom: the header (state, branch, times, the
 * primary that follows the state: Stop while running, Resume when stopped; ⋯ Abandon…, Copy run
 * id), then the workspace (docs/runs-workspace.md): the run's own graph, the steps with who works
 * in each, the selection, its status. A run whose version is no longer kept here shows the needs-you
 * cards, the step list, then Transcript · Files.
 */
import { trialWords } from '../versions/trials';
import { Markdown } from '../ui/Markdown';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, EmptyState, Menu, PageHead, TabPanel, Tabs } from '../ui';
import { Icon } from '../ui/Icon';
import { copyText } from '../ui/CopyButton';
import { editor } from '../store/editor';
import { readVersionDoc } from '../store/projects';
import { href, projectScope, reviewHref, runHref, runsHref } from '../store/route';
import { errorText } from '../server/http';
import { useServerAction } from '../server/useServerAction';
import { abandonRun, answerItem, resumeRun, stopRun, type NeedsItem, type RunView } from './api';
import type { WorkflowFile } from '@flowbench/schema';
import { Dialog, FileViewer } from './FileViewer';
import { NeedsCard } from './NeedsCard';
import { needDomId } from './needsModel';
import { RunGraph } from './RunGraph';
import { DeleteDialog, RestartDialog } from './RunActions';
import { UpdateDialog } from './RunUpdate';
import { updateOffer } from './updateModel';
import { useVersions, versionOf } from '../store/versions';
import { BuildNote } from '../versions/VersionsPage';
import { Workspace } from './Workspace';
import { CommitWork } from './CommitWork';
import { RunControls } from './RunControls';
import { runName } from './history';
import { TalkPanel } from './TalkPanel';
import { RunReview } from './RunReview';
import { Transcript, VOICE_EVENT } from './Transcript';
import { OUT_WORD, pendingOf } from './outputs';
import { settle, workflowOf, type RunWithVersion } from './graph';
import { useNow } from './useNow';
import { closeView, loadView, useRuns } from './store';
import { asRun } from '../store/names';
import { RUN_STATE, agoWord, between, clock, runEnd, isFinished, size, tokensTitle, tokensWord } from './words';

import './runs.css';
import { usePending } from '../shell/pending';

type Tab = 'transcript' | 'files';

const toast = (t: string) => editor().getState().toast(t);
const fail = (e: unknown, what: string) => toast(errorText(e, what));

function Files({ files, steps, onOpen }: { files: RunView['files']; steps: RunView['steps']; onOpen: (p: string) => void }) {
  // Files the workflow promises that nobody wrote yet: ghosts under the written ones, with their step.
  const pending = pendingOf(steps).filter((o) => !files.some((f) => f.path === o.path));
  if (!files.length && !pending.length) return <EmptyState inline icon="folder">The run has written no files yet.</EmptyState>;
  return (
    <>
      {files.length ? (
        <ul className="fb-rfiles">
          {files.map((f) => (
            <li key={f.path}>
              <button type="button" className="x-file" onClick={() => onOpen(f.path)} title={f.path}>
                <Icon name="file" size={14} className="x-g" />
                <span className="x-n">{f.path.replace(/^\.work\/runs\/[^/]+\//, '')}</span>
                <span className="x-s">{size(f.size)}</span>
                <span className="x-t">{clock(f.mtime)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {pending.length ? (
        <>
          <h3 className="fb-rfiles-h">Still to come</h3>
          <ul className="fb-rfiles is-pending" aria-label="Files still to come">
            {pending.map((o) => (
              <li key={o.path} className={`x-file is-${o.state}`} title={o.path}>
                <Icon name={o.state === 'missing' ? 'warn' : 'file'} size={14} className="x-g" />
                <span className="x-n">{o.path.replace(/^\.work\/runs\/[^/]+\//, '')}</span>
                <span className="x-s">{o.step}</span>
                <span className="x-t">{OUT_WORD[o.state as Exclude<typeof o.state, 'made'>]}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

/** Abandon…: ends the run for good, after a reason. From a halt it answers the halt. */
function AbandonDialog({ rid, item, onClose }: { rid: string; item?: NeedsItem; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, err, setErr, run } = useServerAction();
  const go = async () => {
    if (!reason.trim()) return setErr('Say why you abandon it.');
    await run(async () => {
      if (item) await answerItem(rid, { item: item.id, answer: 'abandon', comment: reason.trim() });
      else await abandonRun(rid, reason.trim());
      onClose();
      void loadView(rid);
    }, 'The run was not abandoned.');
  };
  return (
    <Dialog
      title="Abandon this run?"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="danger" disabled={busy} onClick={() => void go()}>
            Abandon run
          </Button>
        </>
      }
    >
      <p className="x-quiet">Ends the run for good. Its branch and files stay.</p>
      <label className="x-input">
        <span className="x-l">Why</span>
        <textarea className="fb-input fb-area" rows={3} value={reason} onChange={(e) => (setReason(e.target.value), setErr(undefined))} />
      </label>
      {err ? (
        <p className="x-err" role="alert">
          <Icon name="error" size={14} /> {err}
        </p>
      ) : null}
    </Dialog>
  );
}

/** A link to one request (`…/runs/<rid>/item/<id>`, from the Inbox or a notification): once the
 *  run is read, scroll its card into view and focus it; an answered one says so. */
function useLinkedRequest(item: string | undefined, run: RunView | undefined) {
  const ready = !!run;
  useEffect(() => {
    if (!item || !run) return;
    const it = run.items.find((i) => i.id === item);
    if (!it || it.answered || it.expired) {
      toast(it?.answered ? `Already answered: ${it.answered.label || it.answered.answer}` : 'That request is no longer open.');
      return;
    }
    // a link on the open page first moves the page to the request's own place: its card shows on the next draw
    const t = setTimeout(() => {
      const el = document.getElementById(needDomId(item));
      if (el) land(el);
    }, 0);
    return () => clearTimeout(t);
    // Once per link (keyed on `ready`, not `run`): a refetch of the same run does not land again.
  }, [item, ready]);
}

/** Brings a request's card into view and focus, marked as the one the link named. */
function land(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
  el.classList.remove('is-linked');
  void el.offsetWidth;
  el.classList.add('is-linked');
}

export function RunPage({ rid, item, review }: { rid: string; item?: string; review?: boolean }) {
  // QA P16-3: while an update waits, a button that starts work says so instead of failing on click
  const waiting = usePending();
  useEffect(() => {
    void loadView(rid);
    return () => closeView();
  }, [rid]);
  const view = useRuns((s) => (s.view?.rid === rid ? s.view : undefined));
  useLinkedRequest(item, view?.run);
  const live = useRuns((s) => s.live);
  const now = useNow(1000);
  const [tab, setTab] = useState<Tab>('transcript');
  // An agent's row in Activity shows its transcript.
  useEffect(() => {
    const on = () => setTab('transcript');
    window.addEventListener(VOICE_EVENT, on);
    return () => window.removeEventListener(VOICE_EVENT, on);
  }, []);
  const [file, setFile] = useState<string | undefined>();
  const [filesOpen, setFilesOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const [abandon, setAbandon] = useState<{ item?: NeedsItem } | null>(null);
  const [hist, setHist] = useState<'restart' | 'delete' | 'update' | undefined>();
  const versions = useVersions();
  // a run with no saved version kept here (started from a workflow file, or its version is gone)
  const vrun = view?.run;
  // the versions kept here are the open project's: another project's run (or one with no project) draws from its own pinned definition
  const ownVersion = (r: { project?: string; version?: number } | undefined) => (r?.version !== undefined && r.project && r.project === projectScope() ? versionOf(versions, r.version) : undefined);
  const pinnedDoc = usePinned(vrun?.project, vrun?.version, !!vrun && !ownVersion(vrun));
  const latest = versions[0];
  const all = useRuns((s) => s.runs);
  const numOf = (r: string): string | undefined => {
    const n = all.find((x) => x.rid === r)?.n;
    return n ? `#${n}` : undefined;
  };
  const [busy, setBusy] = useState(false);
  /** The step the review's Show pointed at: the workspace opens there. */
  const [shown, setShown] = useState<string | undefined>();
  /** The talk panel: closed, or open on a talk / about an item / new (`n` re-focuses on each open). */
  const [talk, setTalk] = useState<{ tid?: string; about?: string; n: number } | null>(null);
  /** Counts the page's asks to open the run's talk inside the workspace. */
  const [askNow, setAskNow] = useState(0);
  const talkAbout = (item: NeedsItem) => setTalk((t) => ({ about: item.id, n: (t?.n ?? 0) + 1 }));
  const talks = view?.talks ?? [];
  // A stopped run's unfinished steps read "Stopped during this step" everywhere on the page.
  const raw = view?.run;
  const run = useMemo(() => (raw ? settle(raw) : raw), [raw]);

  if (!run)
    return (
      <div className="fb-mount fb-run">
        {view?.error ? (
          <EmptyState icon="error" action={<a className="fb-link" href={runsHref()}>All runs</a>}>
            {view.error}
          </EmptyState>
        ) : (
          <p className="x-quiet">Reading the run…</p>
        )}
      </div>
    );

  const pinned: RunWithVersion = run;
  // a newer saved version of the workflow: the run can continue on it (docs/runs-update.md)
  const newer = updateOffer(run, latest, projectScope());
  const w = RUN_STATE[run.state];
  const act = async (f: () => Promise<void>, what: string) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      fail(e, what);
    } finally {
      setBusy(false);
      void loadView(rid);
    }
  };
  // an imported run of the old engine is read only (docs/cutover-spec.md §6, CONV5): it can only be copied by id or deleted
  const primary = run.imported
    ? null
    : run.state === 'running' ? (
      <Button kind="primary" disabled={busy} title="Keeps the work; you can resume it" onClick={() => void act(() => stopRun(rid), 'The run did not stop.')}>
        <Icon name="stop" size={14} /> Stop
      </Button>
    ) : run.state === 'stopped' ? (
      <Button kind="primary" disabled={busy || waiting !== undefined} title={waiting} onClick={() => void act(() => resumeRun(rid), 'The run did not resume.')}>
        Resume
      </Button>
    ) : null;
  const menu = (
    <Menu
      label="More for this run"
      items={[
        { label: 'Copy run id', run: () => copyText(run.runId, () => toast(`Copied ${run.runId}`)) },
        ...(run.imported
          ? [{ label: 'Delete…', danger: true, run: () => setHist('delete') }]
          : [
              ...(newer ? [{ label: `Continue on v${newer.n}…`, run: () => setHist('update') }] : []),
              { label: 'Restart from scratch…', run: () => setHist('restart') },
              ...(isFinished(run.state) ? [] : [{ label: 'Abandon…', danger: true, run: () => setAbandon({}) }]),
              { label: 'Delete…', danger: true, run: () => setHist('delete') },
            ]),
      ]}
    />
  );
  // The workspace needs the run's workflow (its graph): its saved version, else the definition the
  // run is pinned to (a run started from a workflow file has no saved version); without either the
  // page keeps the step list.
  const savedVersion = ownVersion(run);
  const pinnedRaw = savedVersion?.doc ?? pinnedDoc;
  // every block named as the run's plan named it when it was compiled (ADR-0052), so the
  // workspace reads `name` and an old run keeps its names
  const doc = pinnedRaw ? asRun(pinnedRaw, run) : undefined;
  const root = doc ? workflowOf(doc, run.workflowId ?? doc.root) : undefined;
  const open = run.items.filter((i) => !i.answered && !i.expired);
  const last = !open.length ? run.items[0] : undefined;
  const lastEvent = view?.lastEventAt ?? run.lastEventAt;

  return (
    <div className={`fb-mount fb-run${doc && root ? ' is-ws' : ''}${talk ? ' has-talk' : ''}`}>
      <PageHead
        line={
          <span className="fb-rmeta">
            <Badge tone={w.tone} icon={w.icon}>
              {w.word}
            </Badge>
            {run.title ? (
              <span>
                {runName(run)} · {run.folderName}
              </span>
            ) : null}
            {run.request && run.request.trim() !== run.title ? (
              <button type="button" className="fb-link x-req" title="What you asked, in your words" onClick={() => setAsked(true)}>
                What you asked
              </button>
            ) : null}
            {run.trial ? <span className="x-quiet">{trialWords(run.trial)}</span> : null}
            {run.restartOf ? (
              <a className="fb-link" href={runHref(run.restartOf, run.project)}>
                Restart of {numOf(run.restartOf) ?? 'an earlier run'}
              </a>
            ) : null}
            {run.restartedAs ? (
              <a className="fb-link" href={runHref(run.restartedAs, run.project)}>
                Restarted as {numOf(run.restartedAs) ?? 'a new run'}
              </a>
            ) : null}
            {run.continues ? (
              <a className="fb-link" href={runHref(run.continues, run.project)}>
                Continues {numOf(run.continues) ?? 'an earlier run'}
              </a>
            ) : null}
            {run.continuedAs ? (
              <a className="fb-link" href={runHref(run.continuedAs, run.project)}>
                Continued as {numOf(run.continuedAs) ?? 'a newer run'}
              </a>
            ) : null}
            {run.branch ? (
              <span className="x-br" title="Branch">
                <Icon name="branch" size={14} /> {run.branch}
              </span>
            ) : null}
            {pinned.version !== undefined ? (
              <a className="fb-link x-ver" href={href({ screen: 'version', n: pinned.version }, pinned.project ?? projectScope())} title={`The saved version this run started from`}>
                v{pinned.version}
              </a>
            ) : null}
            {savedVersion ? <BuildNote v={savedVersion} /> : null}
            {newer ? (
              <button type="button" className="fb-link x-newer" title={`v${newer.n} was saved after this run started. See what carries over before anything changes.`} onClick={() => setHist('update')}>
                v{newer.n} available · Continue on it
              </button>
            ) : null}
            <span>Started {clock(run.startedAt, now)}</span>
            <span>{between(run.startedAt, runEnd(run), now)}</span>
            {run.tokens ? <span title={tokensTitle(run.tokens, run.costUsd, true)}>{tokensWord(run.tokens)}</span> : null}
            {live === 'lost' ? <span className="x-live">Reconnecting…</span> : run.state === 'running' && lastEvent ? <span className="x-live">{agoWord(lastEvent, now)}</span> : null}
          </span>
        }
        actions={
          <>
            {doc && root ? null : (
            <Button
              aria-pressed={!!talk}
              title="A side conversation that knows where the run is and can act on it"
              onClick={() => setTalk((t) => (t ? null : { ...(talks[0] ? { tid: talks[0].id } : {}), n: 1 }))}
            >
              <Icon name="chats" size={14} /> Talk{talks.length ? <span className="x-count"> · {talks.length}</span> : null}
            </Button>
            )}
            {doc && root && run.files.length ? (
              <Button title="Every file the run wrote, and the ones still to come" onClick={() => setFilesOpen(true)}>
                <Icon name="folder" size={14} /> Files<span className="x-count"> · {run.files.length}</span>
              </Button>
            ) : null}
            {(isFinished(run.state) || run.state === 'stopped' || review) && !run.imported ? (
              <Button
                aria-pressed={!!review}
                title={review ? 'Back to the run' : 'Look back at what ran: held to its definition, each step, what stood out'}
                onClick={() => (location.hash = review ? runHref(rid, run.project) : reviewHref(rid, run.project))}
              >
                <Icon name="outline" size={14} /> Review
              </Button>
            ) : null}
            {primary}
            {menu}
          </>
        }
      />
      {run.note && !open.length && !review ? <p className="fb-rnote">{run.note}</p> : null}
      {!isFinished(run.state) && !run.imported && !review ? <RunControls run={run} onTalk={() => (doc && root ? setAskNow((n) => n + 1) : setTalk((t) => t ?? { ...(talks[0] ? { tid: talks[0].id } : {}), n: 1 }))} /> : null}
      {(run.uncommitted || run.committed) && !run.imported && !review ? <CommitWork key={rid} run={run} /> : null}
      {review ? (
        <RunReview
          run={run}
          lines={view?.lines ?? []}
          onShow={(step) => {
            setShown(step);
            location.hash = runHref(rid, run.project);
          }}
        />
      ) : doc && root ? (
        <Workspace
          doc={doc}
          root={root}
          run={run}
          lines={view?.lines ?? []}
          {...(view?.older ? { older: view.older } : {})}
          {...(view?.earlier ? { earlier: view.earlier } : {})}
          talks={talks}
          now={now}
          item={item}
          show={shown}
          onFile={setFile}
          onAbandon={(it) => setAbandon({ item: it })}
          askNow={askNow}
        />
      ) : (
        <>
        {open.length || last ? (
          <div className="fb-rneeds">
            {/* One primary per view: only the first open card's advancing answer is primary. */}
            {open.map((it, i) => (
              <NeedsCard key={it.id} item={it} now={now} primary={i === 0} onFile={setFile} onAbandon={(item) => setAbandon({ item })} onTalk={talkAbout} />
            ))}
            {last ? <NeedsCard item={last} now={now} after={run.steps.find((r) => r.key === last.key)?.status} onFile={setFile} onAbandon={() => undefined} /> : null}
          </div>
        ) : null}
        <RunGraph run={pinned} now={now} onFile={setFile} />
        <Tabs
          id="fb-run"
          label="Run"
          value={tab}
          onChange={setTab}
          items={[
            { value: 'transcript', label: 'Transcript' },
            { value: 'files', label: 'Files', count: run.files.length },
          ]}
        />
        <TabPanel id="fb-run" value={tab} className="fb-rpanel">
          {tab === 'transcript' ? (
            <Transcript
              lines={view?.lines ?? []}
              lanes={run.lanes}
              steps={run.steps}
              run={run}
              {...(run.copies ? { copies: run.copies } : {})}
              {...(view?.older ? { older: view.older } : {})}
              {...(view?.earlier ? { earlier: view.earlier } : {})}
            />
          ) : (
            <Files files={run.files} steps={run.steps} onOpen={setFile} />
          )}
        </TabPanel>
        </>
      )}
      {asked && run.request ? (
        <Dialog title="What you asked" onClose={() => setAsked(false)} actions={<Button onClick={() => setAsked(false)}>Close</Button>}>
          <div className="fb-rreq">
            <Markdown text={run.request} />
          </div>
        </Dialog>
      ) : null}
      {filesOpen ? (
        <Dialog title="Files of this run" onClose={() => setFilesOpen(false)} actions={<Button onClick={() => setFilesOpen(false)}>Close</Button>}>
          <Files files={run.files} steps={run.steps} onOpen={(f) => (setFilesOpen(false), setFile(f))} />
        </Dialog>
      ) : null}
      {file ? <FileViewer rid={rid} path={file} onOpen={setFile} onClose={() => setFile(undefined)} /> : null}
      {hist === 'update' && newer ? <UpdateDialog run={run} to={newer} onClose={() => setHist(undefined)} /> : null}
      {hist === 'restart' ? <RestartDialog run={run} onClose={() => setHist(undefined)} /> : null}
      {hist === 'delete' ? <DeleteDialog run={run} onClose={() => setHist(undefined)} onDeleted={() => (location.hash = runsHref(run.project))} /> : null}
      {abandon ? <AbandonDialog rid={rid} {...(abandon.item ? { item: abandon.item } : {})} onClose={() => setAbandon(null)} /> : null}
      {talk ? <TalkPanel run={run} open={talk} onClose={() => setTalk(null)} /> : null}
    </div>
  );
}

/** The workflow a run is pinned to (its project's saved version, from the Registry), read once when `want`. */
function usePinned(project: string | undefined, version: number | undefined, want: boolean): WorkflowFile | undefined {
  const [doc, setDoc] = useState<WorkflowFile | undefined>();
  useEffect(() => {
    if (!want || !project || version === undefined) return;
    let live = true;
    readVersionDoc(project, version).then(
      (d) => {
        if (live && Array.isArray(d.workflows) && d.workflows.length) setDoc(d);
      },
      // not readable (gone, or not yours): the page keeps the step list
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [project, version, want]);
  return doc;
}
