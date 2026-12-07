import { shownName } from '@flowbench/core';
/**
 * The run as a workspace (docs/runs-workspace.md): the band with the run's own graph, then three
 * columns. Left: the steps that ran or run, in order, of any kind, with the agents at work under it
 * at any depth. Middle: the selection itself (an agent's conversation, a script's output, a
 * gate's question). Right: the selected step's status (what it produces, its checks, who works
 * there, its time, what comes next). One message box under the middle names who gets it.
 */
import type { Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Button, Segmented } from '../ui/controls';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { answerItem, messageRun, type CopySet, openTalk, readRunFile, sayInTalk, stopTalk, type Lane, type NeedsItem, type RunView, type Talk, type TalkLine, type TranscriptLine } from './api';
import { loadTalk, markAnswered, useRuns } from './store';
import { momentAfter, momentKey, replyTarget } from './needsModel';
import { firstLine } from './inboxModel';
import { talkHint, TalkAsks, TalkLines } from './TalkPanel';
import { useFollow } from '../ui/useFollow';
import { copySetOf, copyState, lastPass, roundWord } from './copies';
import { laneSays, laneTime, proofName, tallyWords, voiceName } from './activity';
import { blockWord, progressWord, type BlockRun, type BlockState } from './graph';
import { judgedBy } from './progress';
import { NeedsCard } from './NeedsCard';
import { outputsOf, OUT_WORD, unchangedWord } from './outputs';
import { RunBand } from './RunBand';
import './workspace.css';
import { Frame, Lines, Story, TaskHead } from './Transcript';
import { sendsOnEnter } from './keys';
import { baseName, changedFiles, doingNow, lastMessage } from './present';
import { actionOf, actionsWords } from './readable';
import { Markdown } from '../ui/Markdown';
import { agentHint, BLOCK_STATE, between, clock, endWord, runEnd, isFinished, runVoiceName, tokensTitle, tokensWord, triesWord, contextWord, CONTEXT_TITLE, liveContext } from './words';
import {
  activePath,
  ancestors,
  below,
  countWork,
  defaultStep,
  foldSiblings,
  foldWord,
  itemsOf,
  laneTree,
  nameOf,
  levelWords,
  listedSteps,
  nextOf,
  openHalt,
  placeOf,
  scopeAt,
  settlePath,
  stepOfItem,
  stepOfLane,
  workWords,
  type LaneNode,
  type Level,
  type Scope,
} from './workspaceModel';

/** What the middle shows: the run's own voice, a step, or one agent in a step. */
export type Sel = { voice: 'run' } | { step: Slug; lane?: string } | { talk: string | null; about?: string; back?: Exclude<Sel, { talk: string | null }> };

export interface WorkspaceProps {
  doc: WorkflowFile;
  root: Workflow;
  run: RunView;
  lines: TranscriptLine[];
  older?: Record<string, TranscriptLine[]>;
  earlier?: Record<string, number>;
  talks: Talk[];
  now: number;
  onFile: (path: string) => void;
  onAbandon: (item: NeedsItem) => void;
  /** Set inside the workspace: "Talk about this" on a card opens an Ask in the middle. */
  onTalk?: (o: { tid?: string; item?: NeedsItem }) => void;
  /** A request linked from the Inbox: its step is selected first. */
  item?: string | undefined;
  /** A step of the run's own workflow picked elsewhere (the Review's Show): selected first. */
  show?: string | undefined;
  /** Each new value opens the run's talk in the middle (the page's "Tell the orchestrator to change the pace", ADR-0060). */
  askNow?: number;
}

const isOpen = (i: NeedsItem) => !i.answered && !i.expired;
const engineOf = (run: RunView) => run.driver === 'engine';

export function Workspace(p: WorkspaceProps) {
  const { doc, root, run, now } = p;
  // Until you move, the page follows the work down into the nested workflow at work.
  // A request linked from the Inbox: the page opens where it is answered, a copy's own too.
  const [linked] = useState((): { path: Level[]; step: Slug; lane?: string } | undefined => (p.item ? placeOf(doc, root, run, p.item) : p.show !== undefined ? { path: [], step: p.show } : undefined));
  const [chosen, setPath] = useState<Level[] | undefined>(() => (linked?.path.length ? linked.path : undefined));
  const auto = useMemo(() => (chosen ? undefined : activePath(doc, root, run)), [chosen, doc, root, run]);
  const path = chosen ?? auto ?? [];
  const scope = useMemo(() => scopeAt(doc, root, run, path), [doc, root, run, path]);
  const [picked, setPicked] = useState<Sel | undefined>(() => (linked ? { step: linked.step, ...(linked.lane ? { lane: linked.lane } : {}) } : undefined));
  // A selection that no longer exists at this level falls back to what needs you or works; never
  // to a nested workflow itself (its steps are in the list, under it).
  const valid = picked && ('voice' in picked || 'talk' in picked || scope.wf.steps.some((s) => s.id === picked.step && s.kind !== 'workflow'));
  const fallback = defaultStep(scope, true);
  const sel: Sel = valid ? picked! : fallback ? { step: fallback } : { voice: 'run' };
  const stepId = 'step' in sel ? sel.step : undefined;
  const step = scope.wf.steps.find((s) => s.id === stepId);
  /** Down into a nested workflow (and on into the one at work in it); its step at work selected. */
  const open = (next: Level[]) => {
    setPath(settlePath(doc, root, run, next));
    setPicked(undefined);
  };
  /** Up to a level: its own steps, never back into the nested one. */
  const up = (next: Level[]) => {
    setPath(next);
    setPicked(undefined);
  };
  const pickAt = (lv: Level[], id: Slug, lane?: string) => {
    const s = scopeAt(doc, root, run, lv).wf.steps.find((x) => x.id === id);
    if (s?.kind === 'workflow') return open([...lv, { block: id }]);
    setPath(lv);
    setPicked({ step: id, ...(lane ? { lane } : {}) });
  };
  // An Inbox link or an agent picked elsewhere names a lane: select it where it works.
  const pickLane = (lane: string) => {
    const l = (scope.run.lanes ?? []).find((x) => x.id === lane);
    const st = l ? stepOfLane(scope, l) : undefined;
    if (st) setPicked({ step: st, lane });
  };
  /** Go to where a request is answered: its level (a copy too), its step, its agent. */
  const openPlace = (id: string): boolean => {
    const at = placeOf(doc, root, run, id);
    if (!at) return false;
    setPath(at.path);
    setPicked({ step: at.step, ...(at.lane ? { lane: at.lane } : {}) });
    return true;
  };
  // A request link that comes while the page is open (the Inbox, a notification, another link) opens
  // that request's own place, found by its id: the place the page had picked is no answer to it.
  const linkedTo = useRef(p.item);
  useEffect(() => {
    if (p.item === undefined || p.item === linkedTo.current) return;
    linkedTo.current = p.item;
    openPlace(p.item);
    // only a new link moves the page: the run changing under it does not
  }, [p.item]);
  // Ask: a side talk, in the middle like any agent. About the request you were looking at, if any.
  const ask = (o: { tid?: string; item?: NeedsItem }) => {
    const back = 'talk' in sel ? sel.back : sel;
    const had = o.item ? p.talks.find((t) => t.about === o.item!.id) : undefined;
    const tid = o.tid ?? had?.id;
    setPicked({ talk: tid ?? null, ...(o.item && !tid ? { about: o.item.id } : {}), ...(back ? { back } : {}) });
  };
  const asked = useRef(p.askNow);
  useEffect(() => {
    if (p.askNow === undefined || p.askNow === asked.current) return;
    asked.current = p.askNow;
    ask(p.talks[0] ? { tid: p.talks[0].id } : {});
    // only a new ask moves the page
  }, [p.askNow]);
  return (
    <div className="fb-rws">
      <RunBand doc={doc} scope={scope} selected={stepId} onPick={(id) => pickAt(scope.path, id)} onPath={up} now={now} />
      <div className="fb-rcols">
        <StepTree doc={doc} root={root} run={run} scope={scope} sel={sel} onPick={pickAt} onSel={setPicked} onOpen={open} talks={p.talks} onAsk={ask} engine={engineOf(run)} />
        <Middle {...p} onTalk={ask} scope={scope} sel={sel} step={step} onLane={pickLane} onSel={setPicked} onAsk={ask} onPlace={openPlace} />
        {step ? <Status scope={scope} step={step} now={now} onFile={p.onFile} onPick={(id) => pickAt(scope.path, id)} /> : <RunStatus run={run} now={now} />}
      </div>
    </div>
  );
}

/* ─────────── left: the steps, and who works in each ─────────── */

/** A step's short state in the list: "asks", "you decide", "57%", "4 steps", or its glyph alone. */
function stepTag(s: Step, b: BlockRun | undefined, scope: Scope): string | undefined {
  if (!b || b.state === 'idle') return undefined;
  if (b.state === 'needs-you') return s.kind === 'gate' ? 'you decide' : 'asks';
  if (b.state === 'running') {
    const t = [...(scope.run.lanes ?? [])].reverse().find((l) => l.key.startsWith(`${scope.wf.id}.${s.id}`) && l.tally)?.tally;
    if (t?.total) return `${Math.round((t.done / t.total) * 100)}%`;
  }
  if (s.kind === 'workflow' && b.progress) return progressWord(b.progress);
  return undefined;
}

/** The rounds before the latest (a loop ran the block again): folded, each copy with how it ended there. */
function EarlierRounds({ set }: { set: CopySet }) {
  const earlier = set.passes.slice(0, -1).reverse();
  return (
    <details className="x-earlier">
      <summary>{earlier.length === 1 ? roundWord(set, earlier[0]!) : `${earlier.length} earlier rounds`}</summary>
      {earlier.map((p) => (
        <div key={p.n}>
          {earlier.length > 1 ? <div className="x-round">{roundWord(set, p)}</div> : null}
          <ol className="x-copies is-past">
            {p.copies.map((c) => (
              <li key={c.id} className="x-copy">
                <span className="x-row" title={c.item ?? c.label}>
                  <span className="x-n">
                    {c.label}
                    {c.title ? <span className="x-t"> {c.title}</span> : null}
                  </span>
                  <StateMark state={c.status === 'done' ? 'done' : c.status === 'failed' ? 'failed' : 'stopped'} />
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </details>
  );
}

const sameLevel = (a: Level[], b: Level[]) => a.length === b.length && a.every((x, i) => x.block === b[i]!.block && (x.copy ?? '') === (b[i]!.copy ?? ''));
const under = (outer: Level[], inner: Level[]) => outer.length <= inner.length && outer.every((x, i) => x.block === inner[i]!.block && (x.copy === undefined || x.copy === inner[i]!.copy));

function StateMark({ state }: { state: BlockState }) {
  const w = BLOCK_STATE[state];
  if (state === 'idle') return null;
  return (
    <span className={`x-g is-${w.tone}`} title={w.word}>
      <Icon name={w.icon} size={14} />
      <span className="sr">{w.word}</span>
    </span>
  );
}

interface TreeProps {
  doc: WorkflowFile;
  root: Workflow;
  run: RunView;
  scope: Scope;
  sel: Sel;
  onPick: (lv: Level[], id: Slug, lane?: string) => void;
  onSel: (s: Sel) => void;
  onOpen: (p: Level[]) => void;
  talks: Talk[];
  onAsk: (o: { tid?: string }) => void;
  engine: boolean;
}

/**
 * The steps as one tree: a nested workflow's steps sit under it (a copy per item first, when it runs
 * once per item), open while the work or your selection is inside, a press away otherwise.
 */
function StepTree(t: TreeProps) {
  const { scope, sel, engine, talks } = t;
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const [toggled, setToggled] = useState<Map<string, boolean>>(new Map());
  const stepId = 'step' in sel ? sel.step : undefined;
  const laneId = 'step' in sel ? sel.lane : undefined;
  const keep = new Set([...(laneId ? [laneId, ...ancestors(scope.run.lanes, laneId).map((l) => l.id)] : [])]);
  const keyOf = (lv: Level[]) => lv.map((x) => `${x.block}${x.copy ? `:${x.copy}` : ''}`).join('/');
  const toggle = (k: string, open: boolean) => setToggled((m) => new Map(m).set(k, !open));

  const laneRows = (s: Scope, lv: Level[], nodes: LaneNode[], depth: number, step: Slug, parent: string): ReactElement[] =>
    foldSiblings(nodes, keep, parent).flatMap((r) => {
      if (r.kind === 'fold' && !unfolded.has(r.id))
        return [
          <li key={r.id} className="x-lane is-fold" style={{ ['--d' as string]: depth }}>
            <button type="button" className="x-row" onClick={() => setUnfolded((u) => new Set(u).add(r.id))} title="Show each one">
              <span className={`x-g is-${r.failed ? 'failed' : 'done'}`} aria-hidden>
                <Icon name={r.failed ? 'error' : 'check'} size={14} />
              </span>
              <span className="x-n">{foldWord(r)}</span>
            </button>
          </li>,
        ];
      const nodes2 = r.kind === 'fold' ? r.nodes : [r.node];
      return nodes2.flatMap((n) => {
        const l = n.lane;
        const w = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
        const on = laneId === l.id;
        const c = countWork(n.kids);
        return [
          <li key={l.id} className={`x-lane is-${l.state}`} style={{ ['--d' as string]: depth }}>
            <button type="button" className={`x-row${on ? ' is-on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => t.onPick(lv, step, l.id)} title={l.title}>
              <span className={`x-g is-${w.tone}`} title={w.word}>
                <Icon name={w.icon} size={14} />
                <span className="sr">{w.word}: </span>
              </span>
              <span className="x-n">
                {nameOf(l, s.run.lanes)}
                {l.title && depth > 0 ? <span className="x-t"> · {l.title}</span> : null}
              </span>
              {l.state === 'waiting' ? <span className="x-tag is-needs">asks</span> : c.total ? <span className="x-tag">+{c.total}</span> : null}
            </button>
          </li>,
          ...laneRows(s, lv, n.kids, depth + 1, step, l.id),
        ];
      });
    });

  const level = (lv: Level[], depth: number): ReactElement => {
    const s = sameLevel(lv, scope.path) ? scope : scopeAt(t.doc, t.root, t.run, lv);
    const here = sameLevel(lv, scope.path);
    return (
      <ol className="x-steps" style={{ ['--lv' as string]: depth }}>
        {listedSteps(s, here ? stepId : undefined).map((x) => {
          const b = s.states.get(x.id);
          const state = b?.state ?? 'idle';
          const on = here && stepId === x.id && !laneId;
          const tag = stepTag(x, b, s);
          const own = `${s.wf.id}.${x.id}`;
          if (x.kind === 'workflow') {
            const inner: Level[] = [...lv, { block: x.id }];
            const k = keyOf(inner);
            const auto = under(inner, scope.path) || state === 'running' || state === 'needs-you';
            const open = toggled.get(k) ?? auto;
            const set = copySetOf(s.run, own);
            const copies = set ? lastPass(set).copies : [];
            return (
              <li key={x.id} className={`x-step is-wf is-${state}`} data-key={own}>
                <div className="x-wfrow">
                  <button type="button" className="x-car" aria-expanded={open} aria-label={open ? `Fold ${shownName(x)}` : `Show the steps of ${shownName(x)}`} onClick={() => toggle(k, open)}>
                    <Icon name="caret" size={14} />
                  </button>
                  <button type="button" className="x-row" onClick={() => t.onOpen(inner)} title={`${STEP.workflow.word} · ${BLOCK_STATE[state].word}`}>
                    <TypeIcon kind={{ step: x.kind }} size={14} />
                    <span className="x-n">{shownName(x)}</span>
                    {tag ? <span className={`x-tag${state === 'needs-you' ? ' is-needs' : ''}`}>{tag}</span> : <StateMark state={state} />}
                  </button>
                </div>
                {open ? (
                  copies.length ? (
                    <>
                    {set && set.passes.length > 1 ? <div className="x-round" data-round={lastPass(set).n}>{roundWord(set, lastPass(set))}</div> : null}
                    <ol className="x-copies">
                      {copies.map((c, i) => {
                        const at: Level[] = [...lv, { block: x.id, copy: c.id }];
                        const ck = keyOf(at);
                        const cst = copyState(c, s.run);
                        const cOpen = toggled.get(ck) ?? under(at, scope.path);
                        return (
                          <li key={c.id} className={`x-copy is-${cst}`}>
                            <div className="x-wfrow">
                              <button type="button" className="x-car" aria-expanded={cOpen} aria-label={cOpen ? 'Fold this copy' : 'Show its steps'} onClick={() => toggle(ck, cOpen)}>
                                <Icon name="caret" size={14} />
                              </button>
                              <button type="button" className={`x-row${under(at, scope.path) && !cOpen ? ' is-on' : ''}`} onClick={() => t.onOpen(at)} title={`Copy ${i + 1} of ${copies.length}`}>
                                <span className="x-n">
                                  {c.label}
                                  {c.title ? <span className="x-t"> {c.title}</span> : null}
                                </span>
                                <StateMark state={cst} />
                              </button>
                            </div>
                            {cOpen ? level(at, depth + 2) : null}
                          </li>
                        );
                      })}
                    </ol>
                    {set && set.passes.length > 1 ? <EarlierRounds set={set} /> : null}
                    </>
                  ) : (
                    level(inner, depth + 1)
                  )
                ) : null}
              </li>
            );
          }
          const tree = x.kind === 'agent' || x.kind === 'script' || x.kind === 'check' ? laneTree(s.run.lanes, own) : [];
          const showLanes = tree.length > 0 && ((here && stepId === x.id) || state === 'running' || state === 'needs-you');
          return (
            <li key={x.id} className={`x-step is-${state}`} data-key={own}>
              <button type="button" className={`x-row${on ? ' is-on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => t.onPick(lv, x.id)} title={`${STEP[x.kind].word} · ${BLOCK_STATE[state].word}`}>
                <TypeIcon kind={{ step: x.kind }} size={14} />
                <span className="x-n">{shownName(x)}</span>
                {tag ? <span className={`x-tag${state === 'needs-you' ? ' is-needs' : ''}`}>{tag}</span> : <StateMark state={state} />}
              </button>
              {showLanes ? <ol className="x-lanes">{laneRows(s, lv, tree.filter((n) => n.lane.kind === 'agent'), 0, x.id, x.id)}</ol> : null}
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <nav className="fb-rtree" aria-label="Steps and who works in them">
      <button type="button" className={`x-voice${'voice' in sel ? ' is-on' : ''}`} aria-current={'voice' in sel ? 'true' : undefined} onClick={() => t.onSel({ voice: 'run' })}>
        {runVoiceName(engine)}
      </button>
      <h3 className="x-h">Steps</h3>
      {level([], 0)}
      <h3 className="x-h">Ask</h3>
      <ol className="x-talks">
        {talks.map((x) => {
          const on = 'talk' in sel && sel.talk === x.id;
          return (
            <li key={x.id}>
              <button type="button" className={`x-row${on ? ' is-on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => t.onAsk({ tid: x.id })}>
                <Icon name="chats" size={14} />
                <span className="x-n">{x.title}</span>
              </button>
            </li>
          );
        })}
        <li>
          <button type="button" className={`x-row x-new${'talk' in sel && sel.talk === null ? ' is-on' : ''}`} onClick={() => t.onAsk({})}>
            <Icon name="add" size={14} />
            <span className="x-n">Ask about the run</span>
          </button>
        </li>
      </ol>
    </nav>
  );
}

/* ─────────── middle: the selection itself ─────────── */

/** An agent's work as a report: where it got to, what it said last, what it did and changed, what
 *  you told it. The same lines as the conversation, regrouped; nothing is asked of the agent for it. */
function LaneReport({ lane, lines, now }: { lane: Lane; lines: TranscriptLine[]; now: number }) {
  const last = lastMessage(lines);
  const did = actionsWords(lines.filter((l) => l.kind === 'tool' && !l.opens).map(actionOf));
  const yours = lines.filter((l) => l.kind === 'you');
  return (
    <div className="fb-lreport">
      <LaneFoot lane={lane} lines={lines} now={now} />
      {last ? (
        <section aria-label="What it said last" className="x-last">
          <Markdown text={last} />
        </section>
      ) : (
        <EmptyState inline icon="chats">{lane.state === 'running' ? 'Nothing said yet.' : 'No words of its own were recorded for this agent.'}</EmptyState>
      )}
      {did ? (
        <Section title="What it did">
          <p className="x-did">{did}</p>
        </Section>
      ) : null}
      {yours.length ? (
        <Section title="What you told it">
          <ul className="x-yours">
            {yours.map((l, i) => (
              <li key={i}>
                <span className="x-at">{clock(l.at, now)}</span> {l.text}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

/** Under an agent's words: while it works, its own plan (when its harness sends one) or what it does
 *  now; once it ended, one result line with the files it changed. All of it read from what any ACP
 *  harness already sends: nothing is asked of the agent for it (present.ts). */
function LaneFoot({ lane, lines, now }: { lane: Lane; lines: TranscriptLine[]; now: number }) {
  const doing = doingNow(lane);
  if (doing.plan)
    return (
      <ol className="fb-lplan" aria-label="Its plan">
        {doing.plan.map((e, i) => (
          <li key={i} className={`is-${e.state}`}>
            <Icon name={e.state === 'done' ? 'check' : e.state === 'running' ? 'running' : 'todo'} size={14} className={e.state === 'running' ? 'x-g is-pulse' : 'x-g'} />
            <span className="sr">{e.state === 'done' ? 'Done' : e.state === 'running' ? 'Now' : 'Later'}</span>
            {e.text}
          </li>
        ))}
      </ol>
    );
  if (doing.now)
    return (
      <p className="fb-lnow">
        <Icon name="running" size={14} className="x-g is-pulse" /> {doing.now}
        {liveContext(lane) ? <span className="x-t" title={CONTEXT_TITLE}> · {contextWord(liveContext(lane)!)}</span> : null}
        {lane.tokens ? <span className="x-t" title={tokensTitle(lane.tokens)}> · {tokensWord(lane.tokens)} so far</span> : null}
      </p>
    );
  if (lane.state !== 'done' && lane.state !== 'failed') return null;
  const files = changedFiles(lines);
  const took = lane.startedAt ? between(lane.startedAt, lane.endedAt, now) : undefined;
  return (
    <section className={`fb-lend is-${lane.state}`} aria-label="Result">
      <p className="x-h">
        <Icon name={lane.state === 'done' ? 'check' : 'error'} size={14} className="x-g" />
        {lane.state === 'done' ? 'Finished' : 'Ended without finishing'}
        {took ? <span className="x-t"> · {took}</span> : null}
        {lane.tokens ? <span className="x-t" title={tokensTitle(lane.tokens)}> · {tokensWord(lane.tokens)}</span> : null}
      </p>
      {files.length ? (
        <ul className="x-files" aria-label="Files it changed">
          {files.map((f) => (
            <li key={f} title={f}>
              <Icon name="file" size={14} /> {baseName(f)}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

type MiddleProps = WorkspaceProps & { scope: Scope; sel: Sel; step: Step | undefined; onLane: (lane: string) => void; onSel: (s: Sel) => void; onAsk: (o: { tid?: string; item?: NeedsItem }) => void; onPlace: (id: string) => boolean };

function Middle(p: MiddleProps) {
  const { scope, sel, step, run, now } = p;
  const names = useMemo(() => new Map((run.lanes ?? []).map((l) => [l.id, voiceName(l)] as const)), [run.lanes]);
  // An agent reads as a conversation, or as a report of it (the same lines, regrouped): your pick holds as you move.
  const [view, setView] = useState<'chat' | 'report'>('chat');
  if ('talk' in sel) return <AskView run={run} sel={sel} talks={p.talks} onBack={() => p.onSel(sel.back ?? { voice: 'run' })} onAsked={(tid) => p.onSel({ ...sel, talk: tid })} />;
  // A request tied to no step and no agent (a permission the run asks) shows wherever you are.
  const loose = run.items.filter((i) => !i.key && !i.lane && isOpen(i));
  const items = step ? [...itemsOf(scope, step.id), ...loose] : run.items.filter((i) => !i.key && !i.lane);
  const tree = step ? laneTree(scope.run.lanes, `${scope.wf.id}.${step.id}`).filter((n) => n.lane.kind === 'agent') : [];
  // An agent step with one agent shows that agent; the lane picked in the list wins.
  const laneId = 'step' in sel ? (sel.lane ?? (step?.kind === 'agent' && tree.length === 1 ? tree[0]!.lane.id : undefined)) : undefined;
  const lane = laneId ? (run.lanes ?? []).find((l) => l.id === laneId) : undefined;
  const up = lane ? ancestors(run.lanes, lane.id) : [];
  // Elsewhere: what needs you outside this selection, one line each, a press away.
  const elsewhere = run.items.filter(isOpen).filter((i) => !items.includes(i));
  /** Go to where a request is answered: its agent, or its step (a gate, a halt), else the run. */
  const openItem = (i: NeedsItem) => {
    if (p.onPlace(i.id)) return;
    if (i.lane) return p.onLane(i.lane);
    const id = stepOfItem(scope, i);
    if (id !== undefined) p.onSel({ step: id });
    else p.onSel({ voice: 'run' });
  };
  // An agent that finished hands on to the next steps: what waits on you there is offered right under its result.
  const handoff = (l: Lane) =>
    l.state === 'done' && step ? elsewhere.filter((i) => !i.lane && nextOf(scope.wf, step.id).some((n) => stepOfItem(scope, i) === n.step.id)) : [];
  const voice = lane?.id ?? '';
  const shown = [...(p.older?.[voice] ?? []), ...p.lines.filter((l) => (l.lane ?? '') === voice)];

  // offered under the finished agent's result, so not again at the top
  const handed = lane ? handoff(lane) : [];
  const above = elsewhere.filter((i) => !handed.includes(i));
  let body: ReactElement;
  let to: Recipient;
  if ('voice' in sel || !step) {
    body = shown.length ? <Story lines={shown} steps={run.steps} names={names} onOpen={p.onLane} /> : <EmptyState inline icon="chats">Nothing said yet.</EmptyState>;
    to = { kind: 'run' };
  } else if (lane) {
    // its own questions, and what its step asks (a halt of the step it works for has no agent)
    const own = items.filter((i) => i.lane === lane.id || (!i.lane && stepOfItem(scope, i) === step.id));
    body = (
      <>
        <div className="fb-lhead">
          <TaskHead who={[...up].reverse().concat(lane).map((x) => nameOf(x, run.lanes)).join(' › ')} step={shownName(step)} line={lane.title} />
          <Segmented label="Show" small value={view} onChange={setView} options={[{ value: 'chat', label: 'Conversation' }, { value: 'report', label: 'Report' }]} />
        </div>
        {view === 'report' ? (
          <LaneReport lane={lane} lines={shown} now={now} />
        ) : shown.length ? <Lines lines={shown} onOpen={p.onLane} names={names} steps={run.steps} /> : !doingNow(lane).plan && !doingNow(lane).now ? <EmptyState inline icon="chats">{lane.state === 'running' ? 'Working. Nothing said yet.' : 'Nothing said.'}</EmptyState> : null}
        <Cards items={[...own, ...loose]} {...p} />
        {view === 'chat' ? <LaneFoot lane={lane} lines={shown} now={now} /> : null}
        {handed.map((i) => (
          <section key={i.id} className="fb-lnext" aria-label={`Next: ${i.step ?? 'a step'}`}>
            <p className="x-h">
              <Icon name="message" size={14} className="x-g" /> Next: {i.step ?? 'a step'} needs you
            </p>
            <p className="x-q">{firstLine(i.question)}</p>
            <Button kind="primary" onClick={() => openItem(i)}>
              {i.kind === 'gate' ? 'Review and decide' : 'Open'}
            </Button>
          </section>
        ))}
      </>
    );
    to = up.length ? { kind: 'view', parent: up[0]!, name: nameOf(up[0]!, run.lanes) } : { kind: 'lane', lane, name: nameOf(lane, run.lanes) };
  } else if (step.kind === 'script' || step.kind === 'check') {
    body = (
      <>
        <ScriptView scope={scope} step={step} now={now} />
        <Cards items={items} {...p} />
      </>
    );
    to = { kind: 'run', why: 'A script can’t be talked to.' };
  } else if (step.kind === 'gate') {
    body = <GateView {...p} scope={scope} step={step} items={items} />;
    to = { kind: 'run' };
  } else if (step.kind === 'trigger') {
    body = <TriggerView run={run} now={now} />;
    to = { kind: 'run' };
  } else if (step.kind === 'end') {
    body = <EndView scope={scope} step={step} />;
    to = { kind: 'run' };
  } else if (tree.length) {
    body = (
      <>
        <Cards items={items} {...p} />
        <ul className="fb-ragents" aria-label={`Who works in ${shownName(step)}`}>
          {tree.map((n) => (
            <AgentRow key={n.lane.id} n={n} now={now} onPick={() => p.onSel({ step: step.id, lane: n.lane.id })} />
          ))}
        </ul>
      </>
    );
    to = { kind: 'run' };
  } else {
    body = (
      <>
        <Cards items={items} {...p} />
        <EmptyState inline icon="idle">{scope.states.get(step.id)?.state === 'idle' ? 'Not started yet.' : 'No agent worked here.'}</EmptyState>
      </>
    );
    to = { kind: 'run' };
  }
  return (
    <section className="fb-rmid fb-rtrans" aria-label="The selection">
      {above.length ? (
        <ul className="x-else" aria-label="Also needs you">
          {above.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className="x-row"
                onClick={() => openItem(i)}
              >
                <Icon name="message" size={14} /> {i.step ?? 'The run'} needs you <span className="x-q">· {firstLine(i.question)}</span>
                <span className="x-go">Open <Icon name="arrow" size={14} /></span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {'voice' in sel || lane ? (
        <Frame voice={voice} lines={shown} left={p.earlier?.[voice] ?? 0} rid={run.rid}>
          {body}
        </Frame>
      ) : (
        <div className="x-frame">
          <div className="x-scroll" tabIndex={0} aria-label={step ? shownName(step) : undefined}>
            {body}
          </div>
        </div>
      )}
      <Compose run={run} to={step && openHalt(items) ? { kind: 'halted' } : to} onParent={(l) => p.onLane(l.id)} onRun={() => p.onSel({ voice: 'run' })} onAsk={() => p.onAsk({})} />
    </section>
  );
}

function Cards({ items, run, now, onFile, onAbandon, onTalk }: { items: NeedsItem[] } & WorkspaceProps) {
  const open = items.filter(isOpen);
  const last = !open.length ? items.find((i) => i.answered) : undefined;
  if (!open.length && !last) return null;
  return (
    <div className="fb-rneeds">
      {open.map((it, i) => (
        <NeedsCard key={it.id} item={it} now={now} primary={i === 0} onFile={onFile} onAbandon={onAbandon} onTalk={(item) => onTalk?.({ item })} />
      ))}
      {last ? <NeedsCard item={last} now={now} after={run.steps.find((r) => r.key === last.key)?.status} onFile={onFile} onAbandon={() => undefined} /> : null}
    </div>
  );
}

function AgentRow({ n, now, onPick }: { n: LaneNode; now: number; onPick: () => void }) {
  const l = n.lane;
  const w = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
  const c = countWork(n.kids);
  const t = laneTime(l, now);
  return (
    <li className={`x-agent is-${l.state}`}>
      <button type="button" className="x-row" onClick={onPick}>
        <span className={`x-g is-${w.tone}`} title={w.word}>
          <Icon name={w.icon} size={14} />
          <span className="sr">{w.word}: </span>
        </span>
        <span className="x-n">{nameOf(l, undefined)}</span>
        <span className="x-t">{l.title}</span>
        <span className="x-now">{laneSays(l)}</span>
        <span className={`x-time${t.quiet ? ' is-quiet' : ''}`}>{[c.total ? `${c.total} under it` : '', t.text].filter(Boolean).join(' · ')}</span>
      </button>
    </li>
  );
}

/** A script's own view: its command, its last line while it runs, then its log's last lines. */
function ScriptView({ scope, step, now }: { scope: Scope; step: Step; now: number }) {
  const own = `${scope.wf.id}.${step.id}`;
  const lane = [...(scope.run.lanes ?? [])].reverse().find((l) => l.kind === 'script' && l.key === own);
  const [text, setText] = useState<string | undefined>();
  const running = lane?.state === 'running';
  // its log is a file in the run's own files once it ended (the engine names it); while it runs, its last line shows
  const path = lane?.log;
  useEffect(() => {
    if (path === undefined) return setText(undefined);
    let live = true;
    readRunFile(scope.run.rid, path).then(
      (f) => live && !f.dir && setText(f.text),
      () => live && setText(undefined),
    );
    return () => void (live = false);
  }, [scope.run.rid, path]);
  const tail = (text ?? '').split(/\r?\n/).filter((l) => !/^::progress\b/.test(l)).slice(-40);
  const cmd = lane ? `${lane.who}${lane.title ? ` ${lane.title}` : ''}` : 'script' in step ? step.script : '';
  return (
    <div className="fb-rscript">
      <p className="x-cmd">
        <TypeIcon kind={{ step: step.kind }} size={14} /> {shownName(step)}
        {cmd ? <code> · {cmd}</code> : null}
      </p>
      {tail.some((l) => l.trim()) ? (
        <pre className="x-out" aria-label="Its output so far">
          {tail.join('\n')}
        </pre>
      ) : lane?.now ? (
        <pre className="x-out">{lane.now}</pre>
      ) : (
        <EmptyState inline icon="idle">{lane ? (running ? 'No output yet.' : `It ${lane.state === 'done' ? 'finished' : 'ended'} without output.`) : 'Not started yet.'}</EmptyState>
      )}
      {lane?.result ? <p className="x-quiet">{lane.result}{lane.endedAt ? ` · ${clock(lane.endedAt, now)}` : ''}</p> : null}
    </div>
  );
}

function GateView({ scope, step, items, ...p }: { scope: Scope; step: Step; items: NeedsItem[] } & WorkspaceProps) {
  const row = scope.states.get(step.id)?.rows[0];
  if (items.length) return <Cards items={items} {...p} />;
  return (
    <div className="fb-rgate">
      <p className="x-q">{'question' in step ? step.question : shownName(step)}</p>
      {row?.gate ? (
        <p className="x-dec">
          <Icon name="check" size={14} /> {row.gate.decision}
          {row.gate.comment ? ` · ‘${row.gate.comment}’` : ''}
        </p>
      ) : (
        <p className="x-quiet">{scope.states.get(step.id)?.state === 'idle' ? 'It asks once the steps before it are done.' : 'Waiting for the question.'}</p>
      )}
    </div>
  );
}

function TriggerView({ run, now }: { run: RunView; now: number }) {
  return (
    <div className="fb-rgate">
      <p className="x-q">{run.title ?? run.workflow}</p>
      <p className="x-quiet">
        Started {clock(run.startedAt, now)} · {run.command}
        {run.branch ? ` · on ${run.branch}` : ''}
      </p>
      {run.engineFolder ? (
        <p className="x-quiet" data-run-folder>
          On the engine's disk: <code>{run.engineFolder}</code>
        </p>
      ) : null}
    </div>
  );
}

function EndView({ scope, step }: { scope: Scope; step: Step }) {
  const b = scope.states.get(step.id);
  const w = blockWord(b);
  const files = outputsOf(b?.rows ?? []);
  return (
    <div className="fb-rgate">
      <p className="x-q">{endWord(scope.run.state, b?.state === 'done', scope.path.length > 0)}</p>
      <p className="x-quiet">
        {w.word}
        {'deliver' in step && step.deliver ? ` · ${step.deliver}` : ''}
        {scope.run.branch ? ` · branch ${scope.run.branch}` : ''}
        {files.length ? ` · ${files.length} files handed over` : ''}
      </p>
    </div>
  );
}

/* ─────────── the one message box ─────────── */

type Recipient = { kind: 'run'; why?: string } | { kind: 'lane'; lane: Lane; name: string } | { kind: 'view'; parent: Lane; name: string } | { kind: 'halted' };

/** Message or Ask: the two ways to talk from the one box. Ask opens a side question that has its own context and never interrupts the run. */
function Mode({ ask, who, onMessage, onAsk }: { ask: boolean; who?: string | undefined; onMessage?: (() => void) | undefined; onAsk?: (() => void) | undefined }) {
  return (
    <span className="x-mode" role="group" aria-label="Talk how">
      {who !== undefined ? (
        <button type="button" aria-pressed={!ask} onClick={ask ? onMessage : undefined} title={ask ? `Back to ${who}` : undefined}>
          To: {who}
        </button>
      ) : null}
      <button type="button" aria-pressed={ask} onClick={ask ? undefined : onAsk} title="A side question with its own context. It knows the run, reads its files, and never interrupts it.">
        <Icon name="chats" size={14} /> Ask
      </button>
    </span>
  );
}

function Compose({ run, to, onParent, onRun, onAsk }: { run: RunView; to: Recipient; onParent: (l: Lane) => void; onRun: () => void; onAsk: () => void }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<{ tone: 'ok' | 'wait' | 'failed'; text: string; at: string } | undefined>();
  if (isFinished(run.state))
    return (
      <div className="x-tcompose is-view">
        <span className="x-hint">The run has finished. Ask about it: why something failed, what changed.</span>
        <Mode ask={false} onAsk={onAsk} />
      </div>
    );
  if (to.kind === 'view')
    return (
      <div className="x-tcompose is-view">
        <span className="x-hint">View only: an agent another agent started takes its messages from it.</span>
        <span className="x-acts">
          <Button size="md" onClick={() => onParent(to.parent)}>
            Message {to.name}
          </Button>
          <Mode ask={false} onAsk={onAsk} />
        </span>
      </div>
    );
  // A halt's card holds the one text field, the note that goes with the way on you pick; its label
  // says so, so the space under it only leads elsewhere.
  if (to.kind === 'halted')
    return (
      <div className="x-tcompose is-view">
        <span className="x-acts">
          <Button kind="quiet" size="md" onClick={onRun} title="The run's conversation">
            Conversation
          </Button>
          <Mode ask={false} onAsk={onAsk} />
        </span>
      </div>
    );
  const lane = to.kind === 'lane' ? to.lane : undefined;
  // A script can't be talked to: then the box speaks to the run, and says so.
  const who = to.kind === 'lane' ? to.name : to.why ? 'the run' : 'the agent at work';
  // an agent waiting on its question takes no message: what is typed here is its reply
  const asked = replyTarget(run.items, lane?.id);
  // what the box said about your last send holds only while things stand as they did then: once the
  // agent picks up the answer, asks again, or the run moves on, the hint speaks of now again
  const moment = momentKey(run, lane, asked?.item.id);
  const said = receipt?.at === moment ? receipt : undefined;
  const setSaid = (s: { tone: 'ok' | 'wait' | 'failed'; text: string }) => setReceipt({ ...s, at: momentAfter(s, moment, run, lane) });
  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    if (asked && !asked.answer) return setSaid({ tone: 'failed', text: 'Not sent: its question takes one of the answers on its card above. Pick one there.' });
    setSending(true);
    try {
      if (asked?.answer) {
        await answerItem(run.rid, { item: asked.item.id, answer: asked.answer.id, comment: t });
        markAnswered(asked.item.id, { answer: asked.answer.id, label: asked.answer.label, comment: t });
        setText('');
        setSaid({ tone: 'ok', text: `Answered ${asked.item.asks ?? who}'s question.` });
        return;
      }
      const r = await messageRun(run.rid, t, false, lane?.id);
      setText('');
      setSaid(r === 'queued' ? { tone: 'wait', text: 'Waiting: it reaches the run when its current turn ends.' } : { tone: 'ok', text: r === 'delivered' ? `Delivered to ${who}.` : `Sent to ${who}.` });
    } catch (e) {
      setSaid({ tone: 'failed', text: `Not sent: ${(e as Error).message}` });
    } finally {
      setSending(false);
    }
  };
  const hint = said?.text ?? (asked ? (asked.answer ? 'It waits on its question: what you send here is your answer.' : 'It waits on its question: pick one of the answers on its card.') : agentHint(run.state, lane ? who : undefined, !!run.answersNow));
  return (
    <form className="x-tcompose" onSubmit={(e) => (e.preventDefault(), void send())}>
      <div className="x-to">
        <Mode ask={false} who={who} onAsk={onAsk} />
        <textarea
          className="fb-input fb-area"
          rows={1}
          aria-label={asked ? `Answer to ${who}'s question` : `Message to ${who}`}
          placeholder={asked ? 'Answer its question' : to.kind === 'run' && to.why ? to.why : `Message ${who}`}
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
        <Button type="submit" size="md" disabled={sending || !text.trim()} title={asked ? "Enter answers the question it asks · Shift+Enter for a new line" : 'Enter sends · Shift+Enter for a new line'}>
          {asked ? 'Answer' : 'Send'}
        </Button>
      </div>
      <span className={`x-hint${said ? ` is-${said.tone}` : ''}`} role="status">
        {hint}
      </span>
    </form>
  );
}

/* ─────────── Ask: a side question, in the middle like any agent ─────────── */

const NO_TALK_LINES: TalkLine[] = [];

function AskView({ run, sel, talks, onBack, onAsked }: { run: RunView; sel: Extract<Sel, { talk: string | null }>; talks: Talk[]; onBack: () => void; onAsked: (tid: string) => void }) {
  const rid = run.rid;
  const talk = sel.talk ? talks.find((t) => t.id === sel.talk) : undefined;
  const stored = useRuns((s) => (talk && s.view?.rid === rid ? s.view.talkLines?.[talk.id] : undefined));
  const lines = stored ?? NO_TALK_LINES;
  const about = run.items.find((i) => i.id === (talk?.about ?? sel.about));
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | undefined>();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (talk && !stored) void loadTalk(rid, talk.id).catch(() => undefined);
  }, [rid, talk?.id, !!stored]);
  useEffect(() => {
    box.current?.focus();
  }, [sel.talk]);
  const follow = useFollow<HTMLDivElement>(`${lines.length}:${talk?.permission?.id ?? ''}:${talk?.working ? 1 : 0}`, talk?.id ?? 'new');
  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setFailed(undefined);
    try {
      if (talk) await sayInTalk(rid, talk.id, t);
      else {
        const tid = await openTalk(rid, t, sel.about);
        onAsked(tid);
        await loadTalk(rid, tid);
      }
      setText('');
    } catch (e) {
      setFailed(`Not sent: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };
  const title = talk?.title ?? (about ? `About: ${about.step ?? 'the run'} ${about.kind === 'halt' ? 'halted' : 'asks'}` : 'A new question');
  return (
    <section className="fb-rmid fb-rtrans is-ask" aria-label="Ask">
      <div className="x-frame">
        <div className="x-scroll" ref={follow.ref} onScroll={follow.onScroll} tabIndex={0} aria-label={title}>
          <div className="fb-rask">
            <p className="x-who">
              <Icon name="chats" size={14} /> {title}
              {talk ? <span className="x-t"> · asked {clock(talk.startedAt)}</span> : null}
            </p>
            {talk && lines.length ? (
              <>
                <TalkLines lines={lines} rid={rid} talk={talk} run={run} />
                {talk.permission ? <TalkAsks rid={rid} talk={talk} /> : null}
                {talk.working && !talk.permission ? <p className="x-working">Thinking…</p> : null}
              </>
            ) : talk ? (
              <p className="x-working">Reading…</p>
            ) : (
              <EmptyState inline icon="chats">
                {about ? 'Ask how to get past it, or tell it what to fix.' : 'Ask what the run is doing, why something failed, or what to change.'}
              </EmptyState>
            )}
          </div>
        </div>
      </div>
      <form className="x-tcompose" onSubmit={(e) => (e.preventDefault(), void send())}>
        <div className="x-to">
          <Mode ask who={sel.back ? backName(sel.back, run) : 'the agent at work'} onMessage={onBack} />
          <textarea
            ref={box}
            className="fb-input fb-area"
            rows={1}
            aria-label="Ask"
            placeholder={about?.kind === 'halt' ? 'Why did it halt? Can you fix it?' : talk ? 'Ask a follow-up' : 'What is it doing now?'}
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
          {talk?.working ? (
            <Button size="md" onClick={() => void stopTalk(rid, talk.id).catch(() => undefined)}>
              <Icon name="stop" size={14} /> Stop
            </Button>
          ) : null}
          <Button type="submit" size="md" disabled={sending || !text.trim() || !!talk?.working} title="Enter sends · Shift+Enter for a new line">
            Ask
          </Button>
        </div>
        <span className={`x-hint${failed ? ' is-failed' : ''}`} role="status">
          {failed ?? talkHint(about)}
        </span>
      </form>
    </section>
  );
}

/** Who the box went to before you asked: the agent, the step's run, or the run's own voice. */
function backName(b: Exclude<Sel, { talk: string | null }>, run: RunView): string {
  if ('step' in b && b.lane) {
    const l = (run.lanes ?? []).find((x) => x.id === b.lane);
    if (l) return nameOf(l, run.lanes);
  }
  return 'the agent at work';
}

/* ─────────── right: the selected step's status ─────────── */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="x-sec">
      <h3 className="x-h">{title}</h3>
      {children}
    </section>
  );
}

/** "Needs you · waiting 7 min · worked 8 h 50 min": how long it worked, and how long it has waited on you. */
function timeLine(b: BlockRun | undefined, items: NeedsItem[], now: number): string {
  if (!b) return '';
  const starts = b.rows.filter((r) => r.startedAt).map((r) => Date.parse(r.startedAt!));
  if (!starts.length) return '';
  const from = Math.min(...starts);
  const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
  const live = b.state === 'running' || b.state === 'needs-you';
  const to = live ? now : ends.length ? Math.max(...ends) : now;
  const ask = items.filter(isOpen).map((i) => Date.parse(i.since));
  const waited = ask.length ? now - Math.min(...ask) : 0;
  const parts = [waited ? `waiting ${between(new Date(now - waited).toISOString(), now, now)}` : '', `${live ? (b.state === 'running' ? 'running' : 'worked') : 'took'} ${between(new Date(from).toISOString(), to - waited, now)}`];
  return parts.filter(Boolean).join(' · ');
}

function Status({ scope, step, now, onFile, onPick }: { scope: Scope; step: Step; now: number; onFile: (p: string) => void; onPick: (id: Slug) => void }) {
  const b = scope.states.get(step.id);
  const w = blockWord(b);
  const own = `${scope.wf.id}.${step.id}`;
  const items = itemsOf(scope, step.id);
  const files = outputsOf(b?.rows ?? []);
  const tree = laneTree(scope.run.lanes, own).filter((n) => n.lane.kind === 'agent');
  const work = countWork(tree);
  // Checks: the proofs its agents ran, and the steps of the workflow that judge it.
  const proofs = (scope.run.lanes ?? []).filter((l) => l.kind === 'script' && below(tree).some((n) => l.key.startsWith(`${n.lane.key}.`)));
  const proofNames = [...new Map(proofs.map((l) => [proofName(l), l])).values()];
  const judges = [...judgedBy(scope.wf)].filter(([, j]) => j === step.id).map(([c]) => scope.wf.steps.find((s) => s.id === c)!);
  const script = step.kind === 'script' || step.kind === 'check' ? [...(scope.run.lanes ?? [])].reverse().find((l) => l.kind === 'script' && l.key === own) : undefined;
  const tries = b?.rows.find((r) => r.tries)?.tries;
  const next = nextOf(scope.wf, step.id);
  return (
    <aside className="fb-rstat" aria-label={`${shownName(step)}: its status`}>
      <p className="x-kind">{STEP[step.kind].word}</p>
      <h2 className="x-name">
        <span className={`x-g is-${w.tone}`} title={w.word}>
          <Icon name={w.icon} size={14} />
        </span>
        {shownName(step)}
      </h2>
      <p className="x-quiet">{[w.word, timeLine(b, items, now), tries ? triesWord(tries) : ''].filter(Boolean).join(' · ')}</p>
      {script?.tally ? (
        <Section title="Tests so far">
          <div className="x-bar" role="img" aria-label={tallyWords(script.tally)}>
            <span className="is-done" style={{ width: `${((script.tally.passed ?? 0) / (script.tally.total ?? (script.tally.done || 1))) * 100}%` }} />
            <span className="is-failed" style={{ width: `${((script.tally.failed ?? 0) / (script.tally.total ?? (script.tally.done || 1))) * 100}%` }} />
          </div>
          <p className="x-line">{`${script.tally.done}${script.tally.total ? ` of ${script.tally.total}` : ''} · ${tallyWords(script.tally)}`}</p>
        </Section>
      ) : null}
      {script ? (
        <Section title="Runs">
          <p className="x-line">
            <code>{`${script.who}${script.title ? ` ${script.title}` : ''}`}</code>
          </p>
        </Section>
      ) : null}
      {step.kind === 'gate' ? (
        <Section title="Who decides">
          <p className="x-line">{'approvers' in step && step.approvers?.length ? step.approvers.join(', ') : 'You'}</p>
          {'decisions' in step ? <p className="x-quiet">{(step.decisions ?? ['approve', 'reject']).join(' · ')}</p> : null}
        </Section>
      ) : null}
      {files.length ? (
        <Section title="Produces">
          <ul className="x-list">
            {files.map((f) => (
              <li key={f.path} className={`is-${f.state}`}>
                {f.state === 'made' ? (
                  <button type="button" className="fb-link x-file" onClick={() => onFile(f.path)} title={f.path}>
                    <Icon name="file" size={14} /> {f.path.split('/').pop()}
                    {f.unchanged ? <span className="x-w">{unchangedWord(f.unchanged)}</span> : null}
                  </button>
                ) : (
                  <span className="x-file" title={f.path}>
                    <Icon name={f.state === 'missing' ? 'warn' : f.state === 'writing' ? 'running' : 'file'} size={14} /> {f.path.split('/').pop()} <span className="x-w">{OUT_WORD[f.state]}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {proofNames.length || judges.length ? (
        <Section title="Checks">
          <ul className="x-list">
            {proofNames.map((l) => {
              const pw = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
              return (
                <li key={l.id}>
                  <Icon name={pw.icon} size={14} className={`x-g is-${pw.tone}`} /> {proofName(l)}
                </li>
              );
            })}
            {judges.map((j) => {
              const jw = blockWord(scope.states.get(j.id));
              return (
                <li key={j.id}>
                  <button type="button" className="fb-link" onClick={() => onPick(j.id)}>
                    <Icon name={jw.icon} size={14} className={`x-g is-${jw.tone}`} /> {shownName(j)}
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      {tree.length ? (
        <Section title="Who works here">
          <p className="x-line">{workWords(work)}</p>
          <ul className="x-list x-who">
            {tree.slice(0, 6).map((n) => (
              <li key={n.lane.id}>
                <span className="x-an">{nameOf(n.lane, scope.run.lanes)}</span>
                {n.lane.tools ? ` · ${n.lane.tools} tools` : ''}
                {liveContext(n.lane) ? <span title={CONTEXT_TITLE}>{` · ${contextWord(liveContext(n.lane)!)}`}</span> : null}
                {n.lane.tokens ? <span title={tokensTitle(n.lane.tokens)}>{` · ${tokensWord(n.lane.tokens)}`}</span> : null}
                {n.kids.length ? ` · started ${n.kids.length}` : ''}
              </li>
            ))}
            {tree.length > 6 ? <li className="x-quiet">and {tree.length - 6} more</li> : null}
            {levelWords(tree).map((lv) => (
              <li key={lv.depth} className="x-lv" style={{ ['--d' as string]: lv.depth }}>
                {lv.text}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {next.length ? (
        <Section title="Next">
          <ul className="x-list">
            {next.map((n) => (
              <li key={`${n.step.id}${n.loop ? ':loop' : ''}`}>
                <button type="button" className="fb-link" onClick={() => onPick(n.step.id)}>
                  <TypeIcon kind={{ step: n.step.kind }} size={14} /> {n.loop ? `on ${n.loop.when ?? 'fail'}, back to ${shownName(n.step)}${n.loop.max ? ` (at most ${n.loop.max} tries)` : ''}` : shownName(n.step)}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </aside>
  );
}

/** The run's own status, when its voice is selected. */
function RunStatus({ run, now }: { run: RunView; now: number }) {
  return (
    <aside className="fb-rstat" aria-label="The run's status">
      <p className="x-kind">Run</p>
      <h2 className="x-ask" title={run.title ?? run.workflow}>{run.title ?? run.workflow}</h2>
      <p className="x-quiet">
        {`Started ${clock(run.startedAt, now)} · ${between(run.startedAt, runEnd(run), now)}`}
        {run.tokens ? <span title={tokensTitle(run.tokens, run.costUsd, true)}>{` · ${tokensWord(run.tokens)}`}</span> : null}
      </p>
      {run.files.length ? (
        <Section title="Files">
          <p className="x-line">{run.files.length} written so far</p>
        </Section>
      ) : null}
    </aside>
  );
}
