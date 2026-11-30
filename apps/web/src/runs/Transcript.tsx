/**
 * The run's transcript, one voice at a time (docs/runs-activity.md): the orchestrator, or one
 * agent it started. Beside it, the list of who spoke, grouped by the step they work for (a fan-out
 * is one group; its finished items fold away while others work); below 760 px one picker. The one
 * running agent shows first, and with several at once their parent, the orchestrator. The
 * orchestrator's line that started an agent opens that agent's transcript.
 */
import { useEffect, useRef, useState } from 'react';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { Markdown } from '../ui/Markdown';
import type { Lane, TranscriptLine } from './api';
import { defaultVoice, foldDone, laneCounts, voiceGroups, voiceName, voicesOf, type Voice, type VoiceGroup } from './activity';
import { actionsWords, readable, type Entry, type Tone } from './readable';
import { BLOCK_STATE, clock } from './words';

type Steps = Array<{ key: string; name: string }>;

export const VOICE_EVENT = 'flowbench:run-voice';
/** Asked for while the transcript was not shown (the Files tab was open): taken when it mounts. */
let pending: string | undefined;
/** Show one agent's transcript (from its row in Activity). */
export const showVoice = (laneId: string) => {
  pending = laneId;
  window.dispatchEvent(new CustomEvent(VOICE_EVENT, { detail: laneId }));
};

const laneWord = (l: Lane) => BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];

const TONE: Record<Tone, { icon: IconName; cls: string; word: string }> = {
  start: { icon: 'arrow', cls: 'is-neutral', word: 'Started' },
  done: { icon: 'check', cls: 'is-done', word: 'Done' },
  failed: { icon: 'error', cls: 'is-failed', word: 'Failed' },
  ask: { icon: 'message', cls: 'is-needs-you', word: 'Asked' },
};

function Ok({ ok }: { ok?: boolean }) {
  return (
    <span className={`x-ok ${ok === false ? 'is-failed' : 'is-done'}`}>
      <Icon name={ok === false ? 'error' : 'check'} size={14} />
      <span className="sr">{ok === false ? 'Failed' : 'Done'}</span>
    </span>
  );
}

/** A stretch of tool calls: one line that says what they did, opening to each call. A failure shows itself. */
function Actions({ e }: { e: Extract<Entry, { t: 'actions' }> }) {
  const failed = e.actions.filter((a) => a.line.ok === false).length;
  const [open, setOpen] = useState(false);
  if (e.actions.length === 1) {
    const a = e.actions[0]!;
    return (
      <li className="x-line is-tool">
        <span className="x-at">{clock(a.line.at)}</span>
        <span className="x-body" title={a.line.text}>
          <Ok ok={a.line.ok} /> {a.text}
        </span>
      </li>
    );
  }
  return (
    <li className="x-line is-tool">
      <span className="x-at">{clock(e.at)}</span>
      <div className="x-body">
        <button type="button" className="x-acts" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="caret" size={14} className="x-car" />
          {e.actions.length} actions · {actionsWords(e.actions)}
          {failed ? (
            <span className="x-fail">
              {' '}
              · <Icon name="error" size={14} /> {failed} failed
            </span>
          ) : null}
        </button>
        {open ? (
          <ol className="x-alist">
            {e.actions.map((a, i) => (
              <li key={i} title={a.line.text}>
                <Ok ok={a.line.ok} /> {a.text}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </li>
  );
}

export function Lines({ lines, onOpen, names, steps }: { lines: TranscriptLine[]; onOpen: (lane: string) => void; names: Map<string, string>; steps: Steps }) {
  return (
    <ol className="fb-rlog">
      {readable(lines, steps).map((e, i) => {
        if (e.t === 'actions') return <Actions key={i} e={e} />;
        if (e.t === 'event')
          return e.marks.map((m, j) => (
            <li key={`${i}-${j}`} className="x-line is-event">
              <span className="x-at">{clock(e.line.at)}</span>
              <span className="x-body">
                <span className={`x-mk ${TONE[m.tone].cls}`}>
                  <Icon name={TONE[m.tone].icon} size={14} />
                  <span className="sr">{TONE[m.tone].word}</span>
                </span>{' '}
                {m.text}
                {e.line.ok === false ? <span className="x-fail"> · did not go through</span> : null}
              </span>
            </li>
          ));
        const l = e.line;
        return (
          <li key={i} className={`x-line is-${l.kind}`}>
            <span className="x-at">{clock(l.at)}</span>
            {l.kind === 'text' ? (
              <div className="x-body">
                <Markdown text={l.text} />
              </div>
            ) : l.kind === 'tool' ? (
              <span className="x-body">
                <Ok ok={l.ok} />{' '}
                {l.opens && names.has(l.opens) ? (
                  <button type="button" className="fb-link x-open" onClick={() => onOpen(l.opens!)} title={`Show what ${names.get(l.opens)} did`}>
                    <TypeIcon kind={{ entity: 'agent' }} size={14} />
                    {names.get(l.opens)}: {l.text}
                  </button>
                ) : (
                  l.text
                )}
              </span>
            ) : l.kind === 'you' ? (
              <span className="x-body">
                <strong>You:</strong> {l.text}
              </span>
            ) : (
              <span className="x-body x-notice">{l.text}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** One agent in the list: its state glyph, its name (the item's number in a fan-out), what it was asked. */
function VoiceRow({ v, on, onPick, inGroup }: { v: Voice; on: boolean; onPick: () => void; inGroup?: VoiceGroup }) {
  const w = v.lane ? laneWord(v.lane) : undefined;
  const n = v.lane?.key.match(/\.(\d+)$/)?.[1];
  // In a group of one agent, the row says only what differs: the item and its task.
  const name = v.lane ? (inGroup?.who && n ? n : inGroup?.who ? v.lane.who : voiceName(v.lane)) : 'An earlier agent';
  return (
    <li>
      <button type="button" aria-current={on ? 'true' : undefined} className={`x-voice${on ? ' is-on' : ''}`} onClick={onPick} title={v.lane?.title}>
        <span className={`x-g is-${w?.tone ?? 'neutral'}`} aria-hidden>
          <Icon name={w?.icon ?? 'idle'} size={14} />
        </span>
        <span className="x-vn">{name}</span>
        {inGroup?.who && n && v.lane?.title ? <span className="x-vt">{v.lane.title}</span> : null}
        {w ? <span className="sr"> · {w.word}</span> : null}
      </button>
    </li>
  );
}

/** A step's agents: its name, then its agents; a busy fan-out folds its finished items away. */
function Group({ g, cur, onPick }: { g: VoiceGroup; cur: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const { shown, folded } = foldDone(g, cur);
  const lanes = g.voices.flatMap((v) => (v.lane ? [v.lane] : []));
  return (
    <li className="x-group">
      <p className="x-gh">
        <span className="x-gn">{g.name}</span>
        {g.who && g.voices.length > 1 ? (
          <span className="x-gw">
            <TypeIcon kind={{ entity: 'agent' }} size={14} />
            <span title={laneCounts(lanes)}>
              {g.who} on {g.voices.length} tasks
            </span>
          </span>
        ) : null}
      </p>
      <ol>
        {shown.map((v) => (
          <VoiceRow key={v.id} v={v} on={v.id === cur} onPick={() => onPick(v.id)} inGroup={g} />
        ))}
        {folded.length ? (
          open ? (
            folded.map((v) => <VoiceRow key={v.id} v={v} on={v.id === cur} onPick={() => onPick(v.id)} inGroup={g} />)
          ) : (
            <li>
              <button type="button" className="x-more" onClick={() => setOpen(true)} aria-expanded={false}>
                <Icon name="check" size={14} /> {folded.length} done
              </button>
            </li>
          )
        ) : null}
      </ol>
    </li>
  );
}

export function Transcript({ lines, lanes, steps = [] }: { lines: TranscriptLine[]; lanes?: Lane[]; steps?: Steps }) {
  const voices = voicesOf(lines, lanes);
  const [picked, setPicked] = useState<string | undefined>(() => {
    const p = pending;
    pending = undefined;
    return p;
  });
  const ref = useRef<HTMLDivElement | null>(null);
  // An agent's row in Activity asks for its transcript (showVoice).
  useEffect(() => {
    const on = (e: Event) => {
      pending = undefined;
      setPicked((e as CustomEvent<string>).detail);
      ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    window.addEventListener(VOICE_EVENT, on);
    return () => window.removeEventListener(VOICE_EVENT, on);
  }, []);
  if (!lines.length) return <EmptyState inline icon="chats">Nothing said yet.</EmptyState>;
  const cur = picked !== undefined && voices.some((v) => v.id === picked) ? picked : defaultVoice(voices);
  const shown = lines.filter((l) => (l.lane ?? '') === cur);
  const names = new Map(voices.flatMap((v) => (v.lane ? [[v.id, voiceName(v.lane)] as const] : [])));
  const lane = voices.find((v) => v.id === cur)?.lane;
  const groups = voiceGroups(voices, steps);
  const log = shown.length ? <Lines lines={shown} onOpen={setPicked} names={names} steps={steps} /> : <EmptyState inline icon="chats">Nothing said yet.</EmptyState>;
  if (voices.length < 2) return <div className="fb-rtrans" ref={ref}>{log}</div>;
  const stepOf = lane ? groups.find((g) => g.voices.some((v) => v.id === cur)) : undefined;
  return (
    <div className="fb-rtrans is-split" ref={ref}>
      {/* Wide: the list of who spoke, by step (Messages, Mail). Narrow: one picker. */}
      <nav className="x-who" aria-label="Whose transcript">
        <ol>
          <li>
            <button type="button" aria-current={cur === '' ? 'true' : undefined} className={`x-voice x-orch${cur === '' ? ' is-on' : ''}`} onClick={() => setPicked('')}>
              <TypeIcon kind={{ entity: 'workflow' }} size={14} />
              <span className="x-vn">Orchestrator</span>
            </button>
          </li>
          {groups.map((g) => (
            <Group key={g.key || 'earlier'} g={g} cur={cur} onPick={setPicked} />
          ))}
        </ol>
      </nav>
      <label className="x-pick">
        <span className="sr">Whose transcript</span>
        <select value={cur} onChange={(e) => setPicked(e.target.value)}>
          <option value="">Orchestrator</option>
          {groups.map((g) => (
            <optgroup key={g.key || 'earlier'} label={g.name}>
              {g.voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.lane ? `${voiceName(v.lane)} · ${laneWord(v.lane).word}` : 'An earlier agent'}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <div className="x-log">
        {lane ? (
          <p className="x-asked">
            <span className="x-an">
              <TypeIcon kind={{ entity: 'agent' }} size={14} />
              {voiceName(lane)}
            </span>
            {stepOf ? <span> · {stepOf.name}</span> : null}
            {lane.title ? <span className="x-at2"> · {lane.title}</span> : null}
          </p>
        ) : null}
        {log}
      </div>
    </div>
  );
}
