/**
 * The run's transcript, one voice at a time (docs/runs-activity.md): the orchestrator, or one
 * agent it started. Beside it, the list of who spoke, grouped by the step they work for (a fan-out
 * is one group; its finished items fold away while others work); below 760 px one picker. The one
 * running agent shows first, and with several at once their parent, the orchestrator. The
 * orchestrator's line that started an agent opens that agent's transcript.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/controls';
import { useFollow } from '../ui/useFollow';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { Markdown } from '../ui/Markdown';
import { messageRun, type CopySet, type Lane, type RunView, type StepRow, type TranscriptLine } from './api';
import { loadEarlier } from './store';
import { sendsOnEnter } from './keys';
import { copyName, defaultVoice, foldDone, holds, kidName, kidsOf, laneCounts, voiceGroups, voiceName, voicesOf, type Voice, type VoiceGroup } from './activity';
import { cleanText } from './present';
import { actionsWords, errorLine, groupActions, lede, readable, story, taskOf, type Action, type GateRow, type Section, type Tone } from './readable';
import { agentHint, BLOCK_STATE, between, clock, duration, isFinished, runVoiceName, stepWord } from './words';
import { useNow } from './useNow';

type Steps = Array<{ key: string; name: string; kind?: string }>;

export const VOICE_EVENT = 'flowbench:run-voice';
/** Asked for while the transcript was not shown (the Files tab was open): taken when it mounts. */
let pending: string | undefined;
/** Show one agent's transcript (from its row in Activity). */
export const PICK_EVENT = 'flowbench:run-pick';
/** Select a step's block in the run graph (from its header in the transcript). */
export const pickStep = (key: string) => window.dispatchEvent(new CustomEvent(PICK_EVENT, { detail: key }));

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

/** How a tool call stands: running (since when), done, failed, or ended without saying how (its turn ended first). */
function Ok({ line }: { line: Pick<TranscriptLine, 'ok' | 'running' | 'at' | 'endedAt'> }) {
  if (line.running) return <Running since={line.at} />;
  // a call reported from its start whose end never came: the turn ended first, so how it went is unknown
  const unknown = line.ok === undefined && line.endedAt !== undefined;
  const cls = unknown ? 'is-neutral' : line.ok === false ? 'is-failed' : 'is-done';
  const word = unknown ? 'Ended before it said how it went' : line.ok === false ? 'Failed' : 'Done';
  return (
    <span className={`x-ok ${cls}`} title={unknown ? word : undefined}>
      <Icon name={unknown ? 'idle' : line.ok === false ? 'error' : 'check'} size={14} />
      <span className="sr">{word}</span>
    </span>
  );
}

/** A call at work: the glyph and how long it has run, ticking (ADR-0051: the page never shows less than the agent did). */
function Running({ since }: { since: string }) {
  const now = useNow(1000);
  return (
    <span className="x-ok is-running">
      <Icon name="running" size={14} />
      <span className="sr">Running</span> <span className="x-el">{duration(Math.max(0, now - Date.parse(since)))}</span>
    </span>
  );
}

/** A stretch of tool calls: one line that says what they did, opening to each call. A failure shows itself. */
/** A line worth reading: an agent's words that are more than the engine's protocol lines. */
const said = (l: TranscriptLine): boolean => l.kind !== 'text' || !!cleanText(l.text);

/** A failed call's error: the line that says what went wrong; the whole output folded under it. */
function Err({ text }: { text: string }) {
  const line = errorLine(text);
  if (line === text.trim()) return <span className="x-err">{line}</span>;
  return (
    <details className="x-err">
      <summary>{line}</summary>
      <pre>{text}</pre>
    </details>
  );
}

function Actions({ e }: { e: { at: string; actions: Action[] } }) {
  const [open, setOpen] = useState(false);
  if (e.actions.length === 1) {
    const a = e.actions[0]!;
    return (
      <li className="x-line is-tool">
        <span className="x-at">{clock(a.line.at)}</span>
        <span className="x-body" title={a.line.text}>
          <Ok line={a.line} /> {a.text}
          {a.line.error ? <Err text={a.line.error} /> : null}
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
          {/* What it did, in words; a call that failed and was tried again is shown in the list, not counted here. */}
          {actionsWords(e.actions)}
        </button>
        {/* a call still at work shows while the stretch is folded */}
        {!open
          ? e.actions
              .filter((a) => a.line.running)
              .map((a, i) => (
                <span key={i} className="x-now">
                  {' '}
                  <Ok line={a.line} /> {a.text}
                </span>
              ))
          : null}
        {open ? (
          <ol className="x-alist">
            {groupActions(e.actions).map((g, i) => (
              <li key={i} title={g.items.map((a) => a.line.text).join('\n')}>
                <Ok line={g.items[0]!.line} /> {g.text}
                {g.items[0]!.line.error ? <Err text={g.items[0]!.line.error} /> : null}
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
      {readable(lines.filter(said), steps).map((e, i) => {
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
                <Markdown text={cleanText(l.text)} />
              </div>
            ) : l.kind === 'tool' ? (
              <span className="x-body">
                <Ok line={l} />{' '}
                {l.opens && names.has(l.opens) ? (
                  <button type="button" className="fb-link x-open" onClick={() => onOpen(l.opens!)} title={`Show what ${names.get(l.opens)} did`}>
                    <TypeIcon kind={{ entity: 'agent' }} size={14} />
                    {l.text.startsWith(`${names.get(l.opens)}: `) ? l.text : `${names.get(l.opens)}: ${l.text}`}
                  </button>
                ) : (
                  l.text
                )}
              </span>
            ) : l.kind === 'you' ? (
              <You text={l.text} />
            ) : l.kind === 'thought' ? (
              <details className="x-body x-thought">
                <summary>Thinking</summary>
                <Markdown text={l.text} />
              </details>
            ) : (
              <span className="x-body x-notice">{l.text}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What you sent, as a chat bubble on the right. */
function You({ text }: { text: string }) {
  return (
    <span className="x-body x-you">
      <span className="sr">You: </span>
      {text}
    </span>
  );
}

/** A message that leads into a question ("… has a question:") or ends with one: it is read whole. */
export const asks = (text: string, first: string): boolean => /:\s*$/.test(first.trim()) || /\?\s*$/.test(text.trim());

/** An agent message: its first paragraph, the rest one click away (the details live in its files and cards). A question shows whole. */
function Lede({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const { first, more } = lede(text);
  if (more && asks(text, first))
    return (
      <div className="x-body">
        <Markdown text={text} />
      </div>
    );
  return (
    <div className="x-body">
      <Markdown text={all ? text : first} />
      {more ? (
        <button type="button" className="fb-link x-more2" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Less' : 'More'}
        </button>
      ) : null}
    </div>
  );
}

/** A gate: what was asked and your answer on one line; the message that came with it folded. */
function Gate({ g }: { g: GateRow }) {
  const [open, setOpen] = useState(false);
  const yes = g.decision ?? g.answer?.text;
  return (
    <li className="x-line is-event is-gate">
      <span className="x-at">{clock(g.at)}</span>
      <span className="x-body">
        <span className="x-mk is-needs-you">
          <Icon name="message" size={14} />
          <span className="sr">Asked</span>
        </span>{' '}
        {g.ask.text.replace(/^Asked /, 'Asked ')}
        {yes ? (
          <span className="x-ans">
            {' '}
            · <strong>You:</strong> {yes}
          </span>
        ) : (
          <span className="x-ans"> · waiting for an answer</span>
        )}
        {g.message ? (
          <>
            {' '}
            <button type="button" className="fb-link x-more2" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide the message' : 'The message'}
            </button>
            {open ? (
              <div className="x-gmsg">
                <Markdown text={g.message.text} />
              </div>
            ) : null}
          </>
        ) : null}
      </span>
    </li>
  );
}

/** Agents the orchestrator started, on one line: "owner · 1, 2, 3" when one agent took several items. */
function Agents({ lines, names, onOpen }: { lines: TranscriptLine[]; names: Map<string, string>; onOpen: (lane: string) => void }) {
  const named = lines.map((l) => ({ l, name: (l.opens && names.get(l.opens)) || l.text }));
  const who = named.map((x) => x.name.replace(/ · \d+$/, ''));
  const one = named.length > 1 && who.every((w) => w === who[0]) && named.every((x) => / · \d+$/.test(x.name));
  const failed = lines.some((l) => l.ok === false);
  return (
    <li className="x-line is-tool">
      <span className="x-at">{clock(lines[0]!.at)}</span>
      <span className="x-body">
        <Ok line={lines.find((l) => l.running) ?? { at: lines[0]!.at, ok: !failed }} /> <TypeIcon kind={{ entity: 'agent' }} size={14} /> {one ? `${who[0]} · ` : null}
        {named.map((x, i) => (
          <span key={i}>
            {i ? ', ' : null}
            {x.l.opens && names.has(x.l.opens) ? (
              <button type="button" className="fb-link x-open" onClick={() => onOpen(x.l.opens!)} title={`${x.l.text}: show what it did`}>
                {one ? x.name.replace(/^.* · /, '') : `${x.name}: ${x.l.text}`}
              </button>
            ) : (
              x.l.text
            )}
          </span>
        ))}
      </span>
    </li>
  );
}

/** The orchestrator's story: one section per step, the current one open; a header selects its block in the graph. */
export function Story({ lines, steps, names, onOpen }: { lines: TranscriptLine[]; steps: StepRow[]; names: Map<string, string>; onOpen: (lane: string) => void }) {
  const sections = story(lines.filter(said), steps);
  const live = sections.findLastIndex((s) => {
    const st = steps.find((x) => x.key === s.key);
    return st?.waiting || st?.status === 'start';
  });
  const dflt = live >= 0 ? live : sections.length - 1;
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const now = Date.now();
  return (
    <ol className="fb-rstory">
      {sections.map((sec: Section, i) => {
        const st = steps.find((x) => x.key === sec.key);
        const isOpen = open[i] ?? i === dflt;
        const w = st ? stepWord(st) : undefined;
        const body = (
          <ol className="fb-rlog">
            {sec.entries.map((e, j) => {
              if (e.t === 'actions') return <Actions key={j} e={e} />;
              if (e.t === 'gate') return <Gate key={j} g={e.gate} />;
              if (e.t === 'agents') return <Agents key={j} lines={e.lines} names={names} onOpen={onOpen} />;
              if (e.t === 'event')
                return (
                  <li key={j} className="x-line is-event">
                    <span className="x-at">{clock(e.at)}</span>
                    <span className="x-body">
                      <span className={`x-mk ${TONE[e.mark.tone].cls}`}>
                        <Icon name={TONE[e.mark.tone].icon} size={14} />
                        <span className="sr">{TONE[e.mark.tone].word}</span>
                      </span>{' '}
                      {e.mark.text}
                    </span>
                  </li>
                );
              const l = e.line;
              return (
                <li key={j} className={`x-line is-${l.kind}`}>
                  <span className="x-at">{clock(l.at)}</span>
                  {l.kind === 'text' ? (
                    <Lede text={cleanText(l.text)} />
                  ) : l.kind === 'you' ? (
                    <You text={l.text} />
                  ) : l.kind === 'thought' ? (
                    <details className="x-body x-thought">
                      <summary>Thinking</summary>
                      <Markdown text={l.text} />
                    </details>
                  ) : (
                    <span className="x-body x-notice">{l.text}</span>
                  )}
                </li>
              );
            })}
          </ol>
        );
        if (!sec.key) return <li key={i} className="x-sec is-pre">{body}</li>;
        const n = sec.entries.length;
        return (
          <li key={i} className={`x-sec${isOpen ? ' is-open' : ''}`}>
            <div className="x-sh">
              <button type="button" className="x-st" aria-expanded={n ? isOpen : undefined} disabled={!n} onClick={() => setOpen({ ...open, [i]: !isOpen })}>
                <Icon name="caret" size={14} className="x-car" />
                <span className={`x-g is-${w?.tone ?? 'neutral'}`}>
                  <Icon name={w?.icon ?? 'idle'} size={14} />
                  <span className="sr">{w?.word}</span>
                </span>
                <span className="x-sn">{st?.name ?? sec.key}</span>
                {st?.gate ? <span className="x-sm">· {st.gate.decision}</span> : null}
                {st?.startedAt ? <span className="x-sm">· {between(st.startedAt, st.endedAt, now)}</span> : null}
                {!n ? <span className="x-sm">· nothing to read</span> : null}
              </button>
              <button type="button" className="x-ingraph" onClick={() => pickStep(sec.key)} title={`Show ${st?.name ?? 'this step'} in the graph`}>
                <Icon name="arrow" size={14} />
                <span className="sr">Show in the graph</span>
              </button>
            </div>
            {isOpen && n ? body : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Whose transcript this is and its task: the agent and its step, a short task title, the full brief folded. */
export function TaskHead({ who, step, line }: { who: string; step?: string | undefined; line?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const t = line ? taskOf(line) : undefined;
  return (
    <div className="x-asked">
      <p className="x-aw">
        <span className="x-an">
          <TypeIcon kind={{ entity: 'agent' }} size={14} />
          {who}
        </span>
        {step ? <span> · {step}</span> : null}
      </p>
      {t ? (
        <p className="x-task">
          <span className="x-tt">{t.title}</span>
          {t.brief || t.owns.length ? (
            <>
              {' '}
              <button type="button" className="fb-link x-more2" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Less' : 'The task'}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {t && open ? (
        <div className="x-brief">
          {t.brief ? <p>{t.brief}</p> : null}
          {t.cut ? <p className="x-quiet">Only the start of this task was recorded.</p> : null}
          {t.owns.length ? (
            <p className="x-owns">
              Owns{' '}
              {t.owns.map((f, i) => (
                <span key={f}>
                  {i ? ', ' : null}
                  <code>{f}</code>
                </span>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One agent in the list: its state glyph, its name (the item's number in a fan-out, a copy's item), what it was asked. */
function VoiceRow({ v, on, onPick, inGroup, name: given, kids = 0 }: { v: Voice; on: boolean; onPick: () => void; inGroup?: VoiceGroup; name?: string; kids?: number }) {
  const w = v.lane ? laneWord(v.lane) : undefined;
  const n = v.lane?.key.match(/\.(\d+)$/)?.[1];
  // In a group of one agent, the row says only what differs: the item and its task.
  const name = given ?? (v.lane ? (inGroup?.who && n ? n : inGroup?.who ? v.lane.who : voiceName(v.lane)) : 'An agent from an earlier try');
  return (
    <button type="button" aria-current={on ? 'true' : undefined} className={`x-voice${on ? ' is-on' : ''}`} onClick={onPick} title={v.lane?.title}>
      <span className={`x-g is-${w?.tone ?? 'neutral'}`} aria-hidden>
        <Icon name={w?.icon ?? 'idle'} size={14} />
      </span>
      <span className="x-vn">{name}</span>
      {!given && inGroup?.who && n && v.lane?.title ? <span className="x-vt">{v.lane.title}</span> : null}
      {kids ? <span className="x-vk" title={`${kids} agents it started`}>+{kids}</span> : null}
      {w ? <span className="sr"> · {w.word}</span> : null}
    </button>
  );
}

interface TreeCtx {
  voices: Voice[];
  cur: string;
  onPick: (id: string) => void;
  steps: StepRow[];
  copies?: CopySet[];
}

/** An agent and, under it, the agents it started (a copy's runner and its agents), at any depth. Open on the path to the picked one, or while one works. */
function VoiceTree({ v, t, inGroup, parent }: { v: Voice; t: TreeCtx; inGroup?: VoiceGroup; parent?: Voice }) {
  const kids = v.id ? kidsOf(t.voices, v.id) : [];
  const open = kids.length > 0 && (holds(t.voices, v.id, t.cur) || kids.some((k) => k.lane?.state === 'running' || k.lane?.state === 'waiting'));
  const name = v.lane ? (parent?.lane ? kidName(v.lane, t.steps, parent.lane) : copyName(v.lane, t.copies)) : undefined;
  return (
    <li>
      <VoiceRow v={v} on={v.id === t.cur} onPick={() => t.onPick(v.id)} inGroup={inGroup} {...(name ? { name } : {})} kids={open ? 0 : kids.length} />
      {open ? (
        <ol className="x-kids">
          {kids.map((k) => (
            <VoiceTree key={k.id} v={k} t={t} parent={v} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/** A step's agents: its name, then its agents; a busy fan-out folds its finished items away. */
function Group({ g, t }: { g: VoiceGroup; t: TreeCtx }) {
  const [open, setOpen] = useState(false);
  const { shown, folded } = foldDone(g, t.cur);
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
          <VoiceTree key={v.id} v={v} t={t} inGroup={g} />
        ))}
        {folded.length ? (
          open ? (
            folded.map((v) => <VoiceTree key={v.id} v={v} t={t} inGroup={g} />)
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

/** Where an agent sits: its step, then the copy and the agents above it ("Build each › T3 Lists can be renamed"). */
function pathOf(voices: Voice[], v: Voice, groups: VoiceGroup[], copies: CopySet[] | undefined): string | undefined {
  const up: string[] = [];
  let at: Voice | undefined = v;
  let top = v;
  while (at?.lane?.parent) {
    const p = voices.find((x) => x.id === at!.lane!.parent);
    if (!p?.lane) break;
    up.unshift(copyName(p.lane, copies) ?? voiceName(p.lane));
    top = p;
    at = p;
  }
  const g = groups.find((x) => x.voices.some((y) => y.id === top.id));
  return [g?.name, ...up].filter(Boolean).join(' › ') || undefined;
}

export interface TranscriptProps {
  lines: TranscriptLine[];
  lanes?: Lane[];
  steps?: StepRow[];
  copies?: CopySet[];
  /** The run: with it, a message box sits under the transcript. */
  run?: RunView;
  /** Earlier lines read on demand, per voice, and how many each still has on the server. */
  older?: Record<string, TranscriptLine[]>;
  earlier?: Record<string, number>;
}

/** The transcript frame: it scrolls by itself, follows the newest line at the bottom, reads earlier lines in at the top. */
export function Frame({ voice, lines, left, rid, children }: { voice: string; lines: TranscriptLine[]; left: number; rid?: string | undefined; children: ReactNode }) {
  const last = lines[lines.length - 1];
  const f = useFollow<HTMLDivElement>(`${lines.length}:${last?.text.length ?? 0}`, voice);
  const [reading, setReading] = useState(false);
  const more = async () => {
    if (!rid || reading) return;
    setReading(true);
    f.keep();
    try {
      await loadEarlier(rid, voice);
    } catch {
      /* the button stays: try again */
    } finally {
      setReading(false);
    }
  };
  return (
    <div className="x-frame">
      <div
        className="x-scroll"
        ref={f.ref}
        tabIndex={0}
        role="log"
        aria-live="off"
        aria-label="Transcript"
        onScroll={() => {
          f.onScroll();
          if (left && f.ref.current && f.ref.current.scrollTop < 8) void more();
        }}
      >
        {left && rid ? (
          <button type="button" className="fb-link x-earlier" onClick={() => void more()} disabled={reading}>
            {reading ? 'Reading earlier lines…' : `Show earlier (${left})`}
          </button>
        ) : null}
        {children}
      </div>
      {f.behind ? (
        <button type="button" className="x-newer" onClick={f.toEnd}>
          New messages <Icon name="caret" size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** Under the transcript: a message straight to the agent shown (or the one at work), and what became of it. */
function Compose({ run, lane, who }: { run: RunView; lane?: Lane | undefined; who?: string | undefined }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<{ tone: 'ok' | 'wait' | 'failed'; text: string } | undefined>();
  const finished = isFinished(run.state);
  const send = async () => {
    const t = text.trim();
    if (!t || sending || finished) return;
    setSending(true);
    try {
      const r = await messageRun(run.rid, t, false, lane?.id);
      setText('');
      setSaid({ tone: 'ok', text: r === 'delivered' ? `Delivered to ${who ?? 'the agent'} directly. It answers while it works.` : `Sent to ${who ?? 'the agent'} directly.` });
    } catch (e) {
      setSaid({ tone: 'failed', text: `Not sent: ${(e as Error).message}` });
    } finally {
      setSending(false);
    }
  };
  if (finished) return null;
  return (
    <form className="x-tcompose" onSubmit={(e) => (e.preventDefault(), void send())}>
      <textarea
        className="fb-input fb-area"
        rows={2}
        aria-label={`Message to ${who ?? 'the agent at work'}`}
        placeholder={who ? `Message ${who}` : 'Message the agent at work'}
        value={text}
        disabled={sending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (sendsOnEnter(e)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="x-crow">
        <span className={`x-hint${said ? ` is-${said.tone}` : ''}`} role="status">
          {said?.text ?? agentHint(run.state, who, !!run.answersNow)}
        </span>
        <Button type="submit" size="md" disabled={sending || !text.trim()} title="Enter sends · Shift+Enter for a new line">
          Send
        </Button>
      </div>
    </form>
  );
}

export function Transcript({ lines: recent, lanes, steps = [], copies, run, older, earlier }: TranscriptProps) {
  const lines = older && Object.keys(older).length ? [...Object.values(older).flat(), ...recent] : recent;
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
  if (!lines.length)
    return (
      <div className="fb-rtrans" ref={ref}>
        <EmptyState inline icon="chats">Nothing said yet.</EmptyState>
        {run ? <Compose run={run} /> : null}
      </div>
    );
  const cur = picked !== undefined && voices.some((v) => v.id === picked) ? picked : defaultVoice(voices);
  // A voice's earlier lines first, then its recent ones (both in their own order).
  const shown = [...(older?.[cur] ?? []), ...recent.filter((l) => (l.lane ?? '') === cur)];
  const names = new Map(voices.flatMap((v) => (v.lane ? [[v.id, voiceName(v.lane)] as const] : [])));
  const lane = voices.find((v) => v.id === cur)?.lane;
  const groups = voiceGroups(voices, steps, copies);
  const log = !shown.length ? <EmptyState inline icon="chats">Nothing said yet.</EmptyState> : cur === '' ? <Story lines={shown} steps={steps} names={names} onOpen={setPicked} /> : <Lines lines={shown} onOpen={setPicked} names={names} steps={steps} />;
  const left = earlier?.[cur] ?? 0;
  if (voices.length < 2)
    return (
      <div className="fb-rtrans" ref={ref}>
        <div className="x-log">
          <Frame voice={cur} lines={shown} left={left} rid={run?.rid}>
            {log}
          </Frame>
          {run ? <Compose run={run} /> : null}
        </div>
      </div>
    );
  const curV = voices.find((v) => v.id === cur);
  const where = lane && curV ? pathOf(voices, curV, groups, copies) : undefined;
  const parentLane = lane?.parent ? voices.find((v) => v.id === lane.parent)?.lane : undefined;
  const curName = lane ? (parentLane ? kidName(lane, steps, parentLane) : (copyName(lane, copies) ?? voiceName(lane))) : '';
  const t: TreeCtx = { voices, cur, onPick: setPicked, steps, ...(copies ? { copies } : {}) };
  // The narrow picker lists the tree flat, each agent under its parent.
  const flat = (v: Voice, d: number, parent?: Voice): Array<{ v: Voice; d: number; name: string }> => [
    { v, d, name: v.lane ? (parent?.lane ? kidName(v.lane, steps, parent.lane) : (copyName(v.lane, copies) ?? voiceName(v.lane))) : 'An agent from an earlier try' },
    ...kidsOf(voices, v.id).flatMap((k) => flat(k, d + 1, v)),
  ];
  return (
    <div className="fb-rtrans is-split" ref={ref}>
      {/* Wide: the list of who spoke, by step (Messages, Mail). Narrow: one picker. */}
      <nav className="x-who" aria-label="Whose transcript">
        <ol>
          <li>
            <button type="button" aria-current={cur === '' ? 'true' : undefined} className={`x-voice x-orch${cur === '' ? ' is-on' : ''}`} onClick={() => setPicked('')}>
              <TypeIcon kind={{ entity: 'workflow' }} size={14} />
              <span className="x-vn">{runVoiceName(run?.driver === 'engine')}</span>
            </button>
          </li>
          {groups.map((g) => (
            <Group key={g.key || 'earlier'} g={g} t={t} />
          ))}
        </ol>
      </nav>
      <label className="x-pick">
        <span className="sr">Whose transcript</span>
        <select value={cur} onChange={(e) => setPicked(e.target.value)}>
          <option value="">{runVoiceName(run?.driver === 'engine')}</option>
          {groups.map((g) => (
            <optgroup key={g.key || 'earlier'} label={g.name}>
              {g.voices.flatMap((v) => flat(v, 0)).map(({ v, d, name }) => (
                <option key={v.id} value={v.id}>
                  {`${'\u2003'.repeat(d)}${name}${v.lane ? ` · ${laneWord(v.lane).word}` : ''}`}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <div className="x-log">
        {lane ? (
          <TaskHead who={parentLane ? `${curName} · ${lane.who}` : curName} step={where} line={lane.copy && !parentLane ? undefined : parentLane && lane.key === parentLane.key ? undefined : lane.title} />
        ) : null}
        <Frame voice={cur} lines={shown} left={left} rid={run?.rid}>
          {log}
        </Frame>
        {run ? <Compose run={run} lane={lane} who={lane ? curName : undefined} /> : null}
      </div>
    </div>
  );
}
