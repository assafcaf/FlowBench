/**
 * One run (`#/runs/<rid>`, design §4). Top to bottom: the header (state, branch, times, the
 * primary that follows the state: Stop while running, Resume when stopped; ⋯ Abandon…, Copy run
 * id), the needs-you cards pinned while open, then the run's workflow graph (design-2 §3: the
 * blocks wear their state; the selected one's facts under it), then Transcript · Files.
 */
import { useEffect, useState } from 'react';
import { Badge, Button, EmptyState, Menu, PageHead, TabPanel, Tabs } from '../ui';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { editor } from '../store/editor';
import { href, projectScope, runsHref } from '../store/route';
import { abandonRun, answerItem, resumeRun, RunsError, stopRun, type NeedsItem, type RunView, type TranscriptLine } from './api';
import { Dialog, FileViewer } from './FileViewer';
import { NeedsCard, needDomId } from './NeedsCard';
import { RunGraph } from './RunGraph';
import type { RunWithVersion } from './graph';
import { useNow } from './RunsPage';
import { closeView, loadView, useRuns } from './store';
import { RUN_STATE, agoWord, between, clock, isFinished, size } from './words';

export { stepTime } from './RunGraph';
import './runs.css';

type Tab = 'transcript' | 'files';

const toast = (t: string) => editor().getState().toast(t);
const fail = (e: unknown, what: string) => toast(e instanceof RunsError ? e.message : what);

function Transcript({ lines }: { lines: TranscriptLine[] }) {
  if (!lines.length) return <EmptyState inline icon="chats">Nothing said yet.</EmptyState>;
  return (
    <ol className="fb-rlog">
      {lines.map((l, i) => (
        <li key={i} className={`x-line is-${l.kind}`}>
          <span className="x-at">{clock(l.at)}</span>
          {l.kind === 'text' ? (
            <div className="x-body">
              <Markdown text={l.text} />
            </div>
          ) : l.kind === 'tool' ? (
            <span className="x-body">
              <span className={`x-ok ${l.ok === false ? 'is-failed' : 'is-done'}`}>
                <Icon name={l.ok === false ? 'error' : 'check'} size={14} />
                <span className="sr">{l.ok === false ? 'Failed' : 'Done'}</span>
              </span>{' '}
              {l.text}
            </span>
          ) : l.kind === 'you' ? (
            <span className="x-body">
              <strong>You:</strong> {l.text}
            </span>
          ) : (
            <span className="x-body x-notice">{l.text}</span>
          )}
        </li>
      ))}
    </ol>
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
  const [file, setFile] = useState<string | undefined>();
  const [abandon, setAbandon] = useState<{ item?: NeedsItem } | null>(null);
  const [busy, setBusy] = useState(false);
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
        ...(isFinished(run.state) ? [] : [{ label: 'Abandon…', danger: true, run: () => setAbandon({}) }]),
      ]}
    />
  );
  const open = run.items.filter((i) => !i.answered && !i.expired);
  const last = !open.length ? run.items[0] : undefined;
  const lastEvent = view.lastEventAt ?? run.lastEventAt;

  return (
    <div className="fb-mount fb-run">
      <PageHead
        line={
          <span className="fb-rmeta">
            <Badge tone={w.tone} icon={w.icon}>
              {w.word}
            </Badge>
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
            <NeedsCard key={it.id} item={it} now={now} primary={i === 0} onFile={setFile} onAbandon={(item) => setAbandon({ item })} />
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
        {tab === 'transcript' ? <Transcript lines={view.lines} /> : <Files files={run.files} onOpen={setFile} />}
      </TabPanel>
      {file ? <FileViewer rid={rid} path={file} onOpen={setFile} onClose={() => setFile(undefined)} /> : null}
      {abandon ? <AbandonDialog rid={rid} {...(abandon.item ? { item: abandon.item } : {})} onClose={() => setAbandon(null)} /> : null}
    </div>
  );
}
