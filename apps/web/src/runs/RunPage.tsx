/**
 * One run (`#/runs/<rid>`, design §4). Top to bottom: the header (state, branch, times, the
 * primary that follows the state: Stop while running, Resume when stopped; ⋯ Abandon…, Copy run
 * id), the needs-you cards pinned while open, then the run's workflow graph (design-2 §3: the
 * blocks wear their state; the selected one's facts under it), then Transcript · Files.
 */
import { useEffect, useState } from 'react';
import { Badge, Button, EmptyState, Menu, PageHead, TabPanel, Tabs } from '../ui';
import { Icon } from '../ui/Icon';
import { editor } from '../store/editor';
import { href, projectScope, runHref, runsHref } from '../store/route';
import { abandonRun, answerItem, messageRun, resumeRun, RunsError, stopRun, type NeedsItem, type RunView } from './api';
import { Dialog, FileViewer } from './FileViewer';
import { NeedsCard, needDomId } from './NeedsCard';
import { RunGraph } from './RunGraph';
import { DeleteDialog, RestartDialog } from './RunActions';
import { runName } from './history';
import { TalkPanel } from './TalkPanel';
import { Transcript, VOICE_EVENT } from './Transcript';
import type { RunWithVersion } from './graph';
import { useNow } from './RunsPage';
import { closeView, loadView, useRuns } from './store';
import { RUN_STATE, agoWord, between, clock, isFinished, size } from './words';

export { stepTime } from './RunGraph';
import './runs.css';

type Tab = 'transcript' | 'files';

const toast = (t: string) => editor().getState().toast(t);
const fail = (e: unknown, what: string) => toast(e instanceof RunsError ? e.message : what);

/** What Send says it will do, by the run's state (pure, tested). */
export function messageHint(state: RunView['state']): string {
  return state === 'running'
    ? 'It reaches the run when its current turn ends. Send now cuts the turn short and keeps the work.'
    : 'The run reads it now, with everything it knows so far, and acts on it.';
}

/** Talk to the run at any time: tell it how to get past a halt, change course, or ask what it is doing. */
function RunMessage({ rid, state }: { rid: string; state: RunView['state'] }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const send = async (now: boolean) => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      const r = await messageRun(rid, t, now);
      setText('');
      toast(r === 'queued' ? 'Sent. The run reads it when its current turn ends.' : r === 'interrupted' ? 'Sent. The run stops its turn and reads it.' : 'Sent. The run is reading it.');
    } catch (e) {
      fail(e, 'The message was not sent.');
    } finally {
      setSending(false);
      void loadView(rid);
    }
  };
  return (
    <form className="fb-rmsg" onSubmit={(e) => (e.preventDefault(), void send(false))}>
      <label className="x-l" htmlFor="fb-rmsg-t">Message the run</label>
      <textarea
        id="fb-rmsg-t"
        className="fb-input fb-area"
        rows={2}
        value={text}
        placeholder="e.g. I set core.autocrlf to false, retry the build"
        disabled={sending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send(false);
          }
        }}
      />
      <div className="x-acts">
        <span className="x-hint">{messageHint(state)}</span>
        {state === 'running' ? (
          <Button disabled={sending || !text.trim()} onClick={() => void send(true)}>
            Send now
          </Button>
        ) : null}
        <Button type="submit" disabled={sending || !text.trim()}>
          Send
        </Button>
      </div>
    </form>
  );
}

function Files({ files, onOpen }: { files: RunView['files']; onOpen: (p: string) => void }) {
  if (!files.length) return <EmptyState inline icon="folder">The run has written no files yet.</EmptyState>;
  return (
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
  );
}

/** Abandon…: ends the run for good, after a reason. From a halt it answers the halt. */
function AbandonDialog({ rid, item, onClose }: { rid: string; item?: NeedsItem; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!reason.trim()) return setErr('Say why you abandon it.');
    setBusy(true);
    try {
      if (item) await answerItem(rid, { item: item.id, answer: 'abandon', comment: reason.trim() });
      else await abandonRun(rid, reason.trim());
      onClose();
      void loadView(rid);
    } catch (e) {
      setErr(e instanceof RunsError ? e.message : 'The run was not abandoned.');
    } finally {
      setBusy(false);
    }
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
    const el = document.getElementById(needDomId(item));
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
    el.classList.remove('is-linked');
    void el.offsetWidth;
    el.classList.add('is-linked');
    // Once per link (keyed on `ready`, not `run`): a refetch of the same run does not land again.
  }, [item, ready]);
}

export function RunPage({ rid, item }: { rid: string; item?: string }) {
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
  const [abandon, setAbandon] = useState<{ item?: NeedsItem } | null>(null);
  const [hist, setHist] = useState<'restart' | 'delete' | undefined>();
  const all = useRuns((s) => s.runs);
  const numOf = (r: string): string | undefined => {
    const n = all.find((x) => x.rid === r)?.n;
    return n ? `#${n}` : undefined;
  };
  const [busy, setBusy] = useState(false);
  /** The talk panel: closed, or open on a talk / about an item / new (`n` re-focuses on each open). */
  const [talk, setTalk] = useState<{ tid?: string; about?: string; n: number } | null>(null);
  const talkAbout = (item: NeedsItem) => setTalk((t) => ({ about: item.id, n: (t?.n ?? 0) + 1 }));
  const talks = view?.talks ?? [];
  const run = view?.run;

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
  const primary =
    run.state === 'running' ? (
      <Button kind="primary" disabled={busy} title="Keeps the work; you can resume it" onClick={() => void act(() => stopRun(rid), 'The run did not stop.')}>
        <Icon name="stop" size={14} /> Stop
      </Button>
    ) : run.state === 'stopped' ? (
      <Button kind="primary" disabled={busy} onClick={() => void act(() => resumeRun(rid), 'The run did not resume.')}>
        Resume
      </Button>
    ) : null;
  const menu = (
    <Menu
      label="More for this run"
      items={[
        { label: 'Copy run id', run: () => void navigator.clipboard?.writeText(run.runId).then(() => toast(`Copied ${run.runId}`)) },
        { label: 'Restart from scratch…', run: () => setHist('restart') },
        ...(isFinished(run.state) ? [] : [{ label: 'Abandon…', danger: true, run: () => setAbandon({}) }]),
        { label: 'Delete…', danger: true, run: () => setHist('delete') },
      ]}
    />
  );
  const open = run.items.filter((i) => !i.answered && !i.expired);
  const last = !open.length ? run.items[0] : undefined;
  const lastEvent = view.lastEventAt ?? run.lastEventAt;

  return (
    <div className={`fb-mount fb-run${talk ? ' has-talk' : ''}`}>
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
            <span>Started {clock(run.startedAt, now)}</span>
            <span>{between(run.startedAt, run.endedAt, now)}</span>
            {live === 'lost' ? <span className="x-live">Reconnecting…</span> : run.state === 'running' && lastEvent ? <span className="x-live">{agoWord(lastEvent, now)}</span> : null}
          </span>
        }
        actions={
          <>
            <Button
              aria-pressed={!!talk}
              title="A side conversation that knows where the run is and can act on it"
              onClick={() => setTalk((t) => (t ? null : { ...(talks[0] ? { tid: talks[0].id } : {}), n: 1 }))}
            >
              <Icon name="chats" size={14} /> Talk{talks.length ? <span className="x-count"> · {talks.length}</span> : null}
            </Button>
            {primary}
            {menu}
          </>
        }
      />
      {run.note && !open.length ? <p className="fb-rnote">{run.note}</p> : null}
      {open.length || last ? (
        <div className="fb-rneeds">
          {/* One primary per view: only the first open card's advancing answer is primary. */}
          {open.map((it, i) => (
            <NeedsCard key={it.id} item={it} now={now} primary={i === 0} onFile={setFile} onAbandon={(item) => setAbandon({ item })} onTalk={talkAbout} />
          ))}
          {last ? <NeedsCard item={last} now={now} onFile={setFile} onAbandon={() => undefined} /> : null}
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
          <>
            {isFinished(run.state) ? null : <RunMessage rid={rid} state={run.state} />}
            <Transcript lines={view.lines} lanes={run.lanes} steps={run.steps} />
          </>
        ) : (
          <Files files={run.files} onOpen={setFile} />
        )}
      </TabPanel>
      {file ? <FileViewer rid={rid} path={file} onOpen={setFile} onClose={() => setFile(undefined)} /> : null}
      {hist === 'restart' ? <RestartDialog run={run} onClose={() => setHist(undefined)} /> : null}
      {hist === 'delete' ? <DeleteDialog run={run} onClose={() => setHist(undefined)} onDeleted={() => (location.hash = runsHref(run.project))} /> : null}
      {abandon ? <AbandonDialog rid={rid} {...(abandon.item ? { item: abandon.item } : {})} onClose={() => setAbandon(null)} /> : null}
      {talk ? <TalkPanel run={run} open={talk} onClose={() => setTalk(null)} /> : null}
    </div>
  );
}
