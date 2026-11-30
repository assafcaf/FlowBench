/**
 * The run's transcript, one voice at a time (docs/runs-activity.md): the orchestrator, or one
 * agent it started. A row of voices on top (each with its state glyph and how much it said); the
 * one running agent shows first, and with several at once their parent, the orchestrator. The
 * orchestrator's line that started an agent opens that agent's transcript.
 */
import { useEffect, useRef, useState } from 'react';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import type { Lane, TranscriptLine } from './api';
import { defaultVoice, voiceName, voicesOf, type Voice } from './activity';
import { BLOCK_STATE, clock } from './words';

export const VOICE_EVENT = 'flowbench:run-voice';
/** Asked for while the transcript was not shown (the Files tab was open): taken when it mounts. */
let pending: string | undefined;
/** Show one agent's transcript (from its row in Activity). */
export const showVoice = (laneId: string) => {
  pending = laneId;
  window.dispatchEvent(new CustomEvent(VOICE_EVENT, { detail: laneId }));
};

const laneWord = (l: Lane) => BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];

function Lines({ lines, onOpen, names }: { lines: TranscriptLine[]; onOpen: (lane: string) => void; names: Map<string, string> }) {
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
      ))}
    </ol>
  );
}

function VoiceTab({ v, on, onPick }: { v: Voice; on: boolean; onPick: () => void }) {
  const w = v.lane ? laneWord(v.lane) : undefined;
  return (
    <button type="button" role="tab" aria-selected={on} className={`x-voice${on ? ' is-on' : ''}`} onClick={onPick} title={v.lane?.title}>
      {w ? (
        <span className={`x-g is-${w.tone}`} aria-hidden>
          <Icon name={w.icon} size={14} />
        </span>
      ) : null}
      {v.lane ? <TypeIcon kind={{ entity: 'agent' }} size={14} /> : null}
      <span className="x-vn">{v.lane ? voiceName(v.lane) : v.id ? 'An earlier agent' : 'Orchestrator'}</span>
      {w ? <span className="sr"> · {w.word}</span> : null}
    </button>
  );
}

export function Transcript({ lines, lanes }: { lines: TranscriptLine[]; lanes?: Lane[] }) {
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
  return (
    <div className="fb-rtrans" ref={ref}>
      {voices.length > 1 ? (
        <div className="x-voices" role="tablist" aria-label="Whose transcript">
          {voices.map((v) => (
            <VoiceTab key={v.id || 'orchestrator'} v={v} on={v.id === cur} onPick={() => setPicked(v.id)} />
          ))}
        </div>
      ) : null}
      {lane?.title ? <p className="x-asked">{lane.title}</p> : null}
      {shown.length ? <Lines lines={shown} onOpen={setPicked} names={names} /> : <EmptyState inline icon="chats">Nothing said yet.</EmptyState>}
    </div>
  );
}
