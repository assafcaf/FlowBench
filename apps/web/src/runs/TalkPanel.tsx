/**
 * Talk: the one place to talk to a run (docked on the right of the run page). "Talk to" picks who:
 * a side talk (its own session, its own context), the orchestrator, or one agent it started. A side
 * talk shows its conversation; the orchestrator or an agent shows its live transcript, and what you
 * send reaches it through the orchestrator's session (its agents are reached through it).
 *
 * A side talk: a side conversation beside a run (docked on the right of the run page). Each talk is its
 * own agent session that is told where the run is on every turn; it reads freely, asks before it
 * runs a command or changes a file, and proposes changes to the run (Retry with a note, a message
 * to the run, Resume) that you apply with one press. Opening a talk from a card ("Talk about
 * this") continues the talk about that card, so related questions share one context.
 * `talkHint`, `proposalState` and `talkFor` are the pure parts (tested).
 */
import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { editor } from '../store/editor';
import {
  answerTalkPermission,
  applyTalkAction,
  messageRun,
  openTalk,
  RunsError,
  sayInTalk,
  stopTalk,
  type NeedsItem,
  type RunView,
  type Talk,
  type TalkAction,
  type TalkLine,
  type TranscriptLine,
} from './api';
import { laneLabel, voiceGroups, voicesOf } from './activity';
import { TalkTo } from './TalkTo';
import { Lines as RunLines } from './Transcript';
import { useFollow } from '../ui/useFollow';
import { sendsOnEnter } from './keys';
import { TALK_MIN, useTalkWidth } from './talkWidth';
import { loadTalk, loadView, useRuns } from './store';
import { agentHint, BLOCK_STATE, clock, isFinished, messageHint, runVoiceName } from './words';

const NO_TALKS: Talk[] = [];
const toast = (t: string) => editor().getState().toast(t);
const fail = (e: unknown, what: string) => toast(e instanceof RunsError ? e.message : what);

/** Which talk the panel opens: the one about `about`, else the one asked for, else none (a new one). */
export function talkFor(talks: Talk[], o: { tid?: string; about?: string }): Talk | undefined {
  if (o.tid) return talks.find((t) => t.id === o.tid);
  if (o.about) return talks.find((t) => t.about === o.about);
  return undefined;
}

/** Can a proposal be applied now, and if not, why (pure). */
export function proposalState(a: TalkAction, talk: Talk | undefined, run: Pick<RunView, 'state' | 'items'>): { can: boolean; why?: string; done?: true } {
  if (talk?.applied?.[a.id]) return { can: false, done: true };
  if (isFinished(run.state)) return { can: false, why: 'The run has finished.' };
  if (a.do === 'retry' && !run.items.some((i) => i.kind === 'halt' && !i.answered && !i.expired)) return { can: false, why: 'No step is halted now.' };
  if (a.do === 'resume' && run.state !== 'stopped') return { can: false, why: 'The run is not stopped.' };
  return { can: true };
}

/** The line under the composer. */
export const talkHint = (about?: NeedsItem): string =>
  about
    ? `It knows this ${about.kind === 'halt' ? 'halt' : about.kind}, where the run is, and reads its log and files. It asks before it runs anything.`
    : 'It knows where the run is and reads its log and files. It asks before it runs anything. The run is not interrupted.';

function Proposal({ a, rid, talk, run }: { a: TalkAction; rid: string; talk: Talk; run: RunView }) {
  const [busy, setBusy] = useState(false);
  const st = proposalState(a, talk, run);
  const go = async () => {
    setBusy(true);
    try {
      await applyTalkAction(rid, talk.id, a.id);
      void loadView(rid);
    } catch (e) {
      fail(e, 'It was not applied.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`fb-tprop${st.done ? ' is-done' : ''}`}>
      <span className="x-k">{a.do === 'retry' ? 'Retry the halted step' : a.do === 'message' ? 'Tell the run' : 'Resume the run'}</span>
      {a.text ? <p className="x-t">{a.text}</p> : null}
      {st.done ? (
        <span className="x-done">
          <Icon name="check" size={14} /> Applied
        </span>
      ) : (
        <span className="x-row">
          <Button kind="primary" size="md" disabled={!st.can || busy} onClick={() => void go()}>
            {a.label}
          </Button>
          {st.why ? <span className="x-why">{st.why}</span> : null}
        </span>
      )}
    </div>
  );
}

function Lines({ lines, rid, talk, run }: { lines: TalkLine[]; rid: string; talk: Talk; run: RunView }) {
  return (
    <ol className="fb-tlines">
      {lines.map((l, i) => (
        <li key={i} className={`x-line is-${l.kind}`}>
          {l.kind === 'you' ? (
            <div className="x-you">{l.text}</div>
          ) : l.kind === 'text' ? (
            <div className="x-said">
              {l.text ? <Markdown text={l.text} /> : null}
              {l.actions?.map((a) => (
                <Proposal key={a.id} a={a} rid={rid} talk={talk} run={run} />
              ))}
            </div>
          ) : l.kind === 'tool' ? (
            <span className="x-tool">
              <Icon name={l.ok === false ? 'error' : 'check'} size={14} /> {l.text}
            </span>
          ) : (
            <span className="x-notice">{l.text}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function Permission({ rid, talk }: { rid: string; talk: Talk }) {
  const p = talk.permission!;
  const [busy, setBusy] = useState(false);
  const go = async (opt: string) => {
    setBusy(true);
    try {
      await answerTalkPermission(rid, talk.id, opt);
    } catch (e) {
      fail(e, 'The answer was not sent.');
    } finally {
      setBusy(false);
    }
  };
  const first = p.options.findIndex((o) => o.kind?.startsWith('allow'));
  return (
    <div className="fb-tperm" role="group" aria-label="It asks to">
      <span className="x-k">It asks to</span>
      <span className="x-tt">{p.title}</span>
      {p.detail ? <pre className="x-detail">{p.detail}</pre> : null}
      <span className="x-row">
        {p.options.map((o, i) => (
          <Button key={o.optionId} size="md" kind={i === first ? 'primary' : undefined} disabled={busy} onClick={() => void go(o.optionId)}>
            {o.name}
          </Button>
        ))}
      </span>
    </div>
  );
}

/** Who the panel talks to: a side talk (new, one of them, or the one about a card), or the run: '' the orchestrator, else an agent's lane id. */
export type Target = { k: 'talk'; tid?: string; about?: string } | { k: 'run'; lane: string };

/** The picker's value for a target, and back (pure). */
export const targetValue = (t: Target, talk?: Talk): string => (t.k === 'run' ? `lane:${t.lane}` : talk ? `talk:${talk.id}` : 'talk:new');
export function parseTarget(v: string): Target {
  if (v.startsWith('lane:')) return { k: 'run', lane: v.slice(5) };
  const id = v.slice(5);
  return id && id !== 'new' ? { k: 'talk', tid: id } : { k: 'talk' };
}

export { messageHint } from './words';

/** The lane of the one agent at work or waiting on an answer, when there is exactly one. */
export function atWork(run: Pick<RunView, 'lanes'>): string | undefined {
  const busy = (run.lanes ?? []).filter((l) => l.state === 'running' || l.state === 'waiting');
  return busy.length === 1 ? busy[0]!.id : undefined;
}

/** The run's transcript for one voice, read-only, the way the Transcript tab draws it. */
function RunVoice({ run, lines, lane, onOpen }: { run: RunView; lines: TranscriptLine[]; lane: string; onOpen: (lane: string) => void }) {
  const voices = voicesOf(lines, run.lanes);
  const names = new Map(voices.flatMap((v) => (v.lane ? [[v.id, laneLabel(v.lane).name] as const] : [])));
  const shown = lines.filter((l) => (l.lane ?? '') === lane);
  if (!shown.length)
    return (
      <EmptyState inline icon="chats">
        Nothing said yet.
      </EmptyState>
    );
  return <RunLines lines={shown} onOpen={onOpen} names={names} steps={run.steps} />;
}
const NO_LINES: TranscriptLine[] = [];
const useRunLines = (rid: string) => useRuns((s) => (s.view?.rid === rid ? s.view.lines : NO_LINES));

export function TalkPanel({ run, open, onClose }: { run: RunView; open: { tid?: string; about?: string; lane?: string; n: number }; onClose: () => void }) {
  const rid = run.rid;
  const talks = useRuns((s) => (s.view?.rid === rid ? (s.view.talks ?? NO_TALKS) : NO_TALKS));
  const runLines = useRunLines(rid);
  const engine = run.driver === 'engine';
  // A run the app walks has no orchestrator to write to: "the run" means the one agent at work, when there is one.
  const fromOpen = (): Target => (open.lane !== undefined ? { k: 'run', lane: open.lane === '' && engine ? (atWork(run) ?? '') : open.lane } : { k: 'talk', ...(open.tid ? { tid: open.tid } : {}), ...(open.about ? { about: open.about } : {}) });
  const [target, setTarget] = useState<Target>(fromOpen);
  useEffect(() => {
    setTarget(fromOpen());
  }, [open.n, open.tid, open.about, open.lane]);
  const talk = target.k === 'talk' ? talkFor(talks, target) : undefined;
  const lines = useRuns((s) => (talk && s.view?.rid === rid ? s.view.talkLines?.[talk.id] : undefined));
  const about = target.k === 'talk' ? run.items.find((i) => i.id === (talk?.about ?? target.about)) : undefined;
  const voices = voicesOf(runLines, run.lanes);
  const groups = voiceGroups(voices, run.steps);
  const lane = target.k === 'run' && target.lane ? run.lanes?.find((l) => l.id === target.lane) : undefined;
  const agent = lane ? laneLabel(lane).name : undefined;
  const size = useTalkWidth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (talk && !lines) void loadTalk(rid, talk.id).catch(() => undefined);
  }, [rid, talk?.id, !!lines]);
  useEffect(() => {
    box.current?.focus();
  }, [open.n]);
  const shownCount = target.k === 'run' ? runLines.filter((l) => (l.lane ?? '') === target.lane).length : (lines?.length ?? 0);
  // A chat's scroll: follow the newest line only at the bottom; scrolled up, it stays put.
  const follow = useFollow<HTMLDivElement>(`${shownCount}:${talk?.permission?.id ?? ''}:${talk?.working ? 1 : 0}`, targetValue(target, talk));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('.fb-rdlg') && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const finished = isFinished(run.state);
  const send = async (now = false) => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      if (target.k === 'run') {
        const r = await messageRun(rid, t, now, target.lane || undefined);
        if (engine) toast(r === 'delivered' ? `Delivered to ${agent ?? 'the agent'} directly. It answers while it works.` : `Sent to ${agent ?? 'the agent'} directly.`);
        else toast(r === 'delivered' ? 'Sent. The run answers while it works.' : r === 'queued' ? 'Sent. The run reads it when its current turn ends.' : r === 'interrupted' ? 'Sent. The run stops its turn and reads it.' : 'Sent. The run is reading it.');
        void loadView(rid);
      } else if (talk) await sayInTalk(rid, talk.id, t);
      else {
        const tid = await openTalk(rid, t, target.about);
        setTarget({ k: 'talk', tid });
        await loadTalk(rid, tid);
      }
      setText('');
    } catch (e) {
      fail(e, 'The message was not sent.');
    } finally {
      setSending(false);
    }
  };

  const title = target.k === 'run' ? (agent ?? runVoiceName(engine)) : (talk?.title ?? (about ? `${about.step ?? about.key ?? 'The run'} ${about.kind === 'halt' ? 'halted' : about.kind}` : 'New talk'));
  const sub =
    target.k === 'run'
      ? lane
        ? [laneLabel(lane).detail, BLOCK_STATE[lane.state === 'waiting' ? 'needs-you' : lane.state].word].filter(Boolean).join(' · ')
        : engine
          ? 'The steps the app ran; each agent is its own session'
          : 'Runs the workflow; its transcript, live'
      : talk
        ? `Side talk · started ${clock(talk.startedAt)}`
        : 'Side talk: its own context; it knows the run and can act on it';
  const runDisabled = target.k === 'run' && finished;
  return (
    <aside className={`fb-talk${size.wide ? ' is-wide' : ''}`} aria-label="Talk to the run">
      <div
        className="x-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the Talk panel"
        aria-valuemin={TALK_MIN}
        aria-valuemax={size.max}
        aria-valuenow={size.width}
        tabIndex={0}
        title="Drag to resize · double-click for the usual width"
        onPointerDown={size.startDrag}
        onKeyDown={size.onKey}
        onDoubleClick={size.reset}
      />
      <header className="x-head">
        <TalkTo
          current={target.k === 'run' ? target : { k: 'talk', ...(talk ? { tid: talk.id } : {}) }}
          talks={talks}
          groups={groups}
          engine={engine}
          icon={target.k === 'run' ? <TypeIcon kind={{ entity: lane ? 'agent' : 'workflow' }} size={20} /> : <Icon name="chats" size={20} />}
          title={title}
          sub={sub}
          onPick={(p) => (setTarget(p), box.current?.focus())}
        />
        <Button
          kind="quiet"
          icon
          aria-label={size.wide ? 'Usual width' : 'Wide: read at full width'}
          title={size.wide ? 'Usual width' : 'Wide: read at full width'}
          aria-pressed={size.wide}
          onClick={() => size.setWide(!size.wide)}
        >
          <Icon name={size.wide ? 'exitFullscreen' : 'fullscreen'} size={16} />
        </Button>
        <Button kind="quiet" icon aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </Button>
      </header>
      <div className="x-body" ref={follow.ref} onScroll={follow.onScroll}>
        {target.k === 'run' ? (
          <RunVoice run={run} lines={runLines} lane={target.lane} onOpen={(l) => setTarget({ k: 'run', lane: l })} />
        ) : talk && lines ? (
          <>
            <Lines lines={lines} rid={rid} talk={talk} run={run} />
            {talk.permission ? <Permission rid={rid} talk={talk} /> : null}
            {talk.working && !talk.permission ? <p className="x-working">Thinking…</p> : null}
          </>
        ) : talk ? (
          <p className="x-working">Reading the talk…</p>
        ) : (
          <EmptyState inline icon="chats">
            {about ? 'Ask how to get past it, or tell it what to fix.' : 'Ask what the run is doing, why something failed, or tell it what to fix.'}
          </EmptyState>
        )}
      </div>
      {follow.behind ? (
        <button type="button" className="x-newer" onClick={follow.toEnd}>
          New messages <Icon name="caret" size={14} />
        </button>
      ) : null}
      <form className="x-compose" onSubmit={(e) => (e.preventDefault(), void send())}>
        <textarea
          ref={box}
          className="fb-input fb-area"
          rows={3}
          aria-label={`Message to ${target.k === 'run' ? (agent ?? (engine ? 'the agent at work' : 'the orchestrator')) : 'the side talk'}`}
          value={text}
          placeholder={
            target.k === 'run'
              ? agent
                ? engine
                  ? 'e.g. Keep the old API'
                  : `e.g. Tell ${agent} to keep the old API`
                : 'e.g. I set core.autocrlf to false, retry the build'
              : about?.kind === 'halt'
                ? 'e.g. Why did it halt? Can you fix it?'
                : 'e.g. What is it doing now?'
          }
          disabled={sending || runDisabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (sendsOnEnter(e)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="x-acts">
          <span className="x-hint">{target.k === 'run' ? (engine ? agentHint(run.state, agent, !!run.answersNow) : messageHint(run.state, agent, run.answersNow)) : talkHint(about)}</span>
          {talk?.working ? (
            <Button size="md" onClick={() => void stopTalk(rid, talk.id).catch((e) => fail(e, 'It did not stop.'))}>
              <Icon name="stop" size={14} /> Stop
            </Button>
          ) : null}
          {target.k === 'run' && !engine && !lane && run.state === 'running' && !run.answersNow ? (
            <Button size="md" disabled={sending || !text.trim()} onClick={() => void send(true)} title="Cuts the current turn short; the work is kept">
              Send now
            </Button>
          ) : null}
          <Button type="submit" size="md" disabled={sending || runDisabled || !text.trim() || !!talk?.working} title="Enter sends · Shift+Enter for a new line">
            Send
          </Button>
        </div>
      </form>
    </aside>
  );
}

export { Lines as TalkLines, Permission as TalkAsks };
