/**
 * The run as a workspace (docs/runs-workspace.md): the band with the run's own graph, then three
 * columns. Left: every step of the level in order, of any kind, with the agents at work under it
 * at any depth. Middle: the selection itself (an agent's conversation, a script's output, a
 * gate's question). Right: the selected step's status (what it produces, its checks, who works
 * there, its time, what comes next). One message box under the middle names who gets it.
 */
import type { Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from '../ui/controls';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { messageRun, readRunFile, type Lane, type NeedsItem, type RunView, type Talk, type TranscriptLine } from './api';
import { laneSays, laneTime, proofName, tallyWords, voiceName } from './activity';
import { blockWord, progressWord, type BlockRun } from './graph';
import { judgedBy } from './progress';
import { NeedsCard } from './NeedsCard';
import { outputsOf, OUT_WORD } from './outputs';
import { RunBand } from './RunBand';
import './workspace.css';
import { Frame, Lines, Story, TaskHead } from './Transcript';
import { sendsOnEnter } from './keys';
import { agentHint, BLOCK_STATE, between, clock, isFinished, messageHint, runVoiceName, triesWord } from './words';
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
  nextOf,
  scopeAt,
  stepOfLane,
  stepsInOrder,
  workWords,
  type LaneNode,
  type Level,
  type Scope,
} from './workspaceModel';

/** What the middle shows: the run's own voice, a step, or one agent in a step. */
export type Sel = { voice: 'run' } | { step: Slug; lane?: string };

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
  onTalk: (o: { tid?: string; item?: NeedsItem }) => void;
  /** A request linked from the Inbox: its step is selected first. */
  item?: string | undefined;
}

const isOpen = (i: NeedsItem) => !i.answered && !i.expired;
const engineOf = (run: RunView) => run.driver === 'engine';

export function Workspace(p: WorkspaceProps) {
  const { doc, root, run, now } = p;
  // Until you move, the page follows the work down into the nested workflow at work.
  const [chosen, setPath] = useState<Level[] | undefined>();
  const auto = useMemo(() => (chosen ? undefined : activePath(doc, root, run)), [chosen, doc, root, run]);
  const path = chosen ?? auto ?? [];
  const scope = useMemo(() => scopeAt(doc, root, run, path), [doc, root, run, path]);
  const [picked, setPicked] = useState<Sel | undefined>(() => {
    const it = p.item ? run.items.find((i) => i.id === p.item) : undefined;
    const l = it?.lane ? (run.lanes ?? []).find((x) => x.id === it.lane) : undefined;
    const id = l ? l.key.split('.')[1] : it?.key?.startsWith(`${root.id}.`) ? it.key.split('.')[1] : undefined;
    return id && root.steps.some((s) => s.id === id) ? { step: id, ...(l ? { lane: l.id } : {}) } : undefined;
  });
  // A selection that no longer exists at this level falls back to what needs you or works.
  const sel: Sel = picked && ('voice' in picked || scope.wf.steps.some((s) => s.id === picked.step)) ? picked : { step: defaultStep(scope) ?? '' };
  const stepId = 'step' in sel ? sel.step : undefined;
  const step = scope.wf.steps.find((s) => s.id === stepId);
  const open = (next: Level[]) => {
    setPath(next);
    setPicked(undefined);
  };
  const pick = (id: Slug) => {
    const s = scope.wf.steps.find((x) => x.id === id);
    // A nested workflow opens in place: the band shows its own graph.
    if (s?.kind === 'workflow' && stepId === id) return open([...scope.path, { block: id }]);
    setPicked({ step: id });
  };
  // An Inbox link or an agent picked elsewhere names a lane: select it where it works.
  const pickLane = (lane: string) => {
    const l = (scope.run.lanes ?? []).find((x) => x.id === lane);
    const st = l ? stepOfLane(scope, l) : undefined;
    if (st) setPicked({ step: st, lane });
  };
  return (
    <div className="fb-rws">
      <RunBand scope={scope} selected={stepId} onPick={pick} onPath={open} />
      <div className="fb-rcols">
        <StepTree scope={scope} sel={sel} onSel={setPicked} onOpen={open} talks={p.talks} onTalk={(tid) => p.onTalk({ tid })} engine={engineOf(run)} />
        <Middle {...p} scope={scope} sel={sel} step={step} onLane={pickLane} onSel={setPicked} onOpen={(id) => open([...scope.path, { block: id }])} />
        {step ? <Status scope={scope} step={step} now={now} onFile={p.onFile} onPick={pick} /> : <RunStatus run={run} now={now} />}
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

function StepTree({ scope, sel, onSel, onOpen, talks, onTalk, engine }: { scope: Scope; sel: Sel; onSel: (s: Sel) => void; onOpen: (p: Level[]) => void; talks: Talk[]; onTalk: (tid: string) => void; engine: boolean }) {
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const steps = stepsInOrder(scope);
  const stepId = 'step' in sel ? sel.step : undefined;
  const laneId = 'step' in sel ? sel.lane : undefined;
  const keep = new Set([...(laneId ? [laneId, ...ancestors(scope.run.lanes, laneId).map((l) => l.id)] : [])]);
  const nested = scope.crumbs.length > 1;
  const level = nested ? `${scope.crumbs.at(-1)!.name}${scope.copies ? ` · copy ${scope.copies.all.indexOf(scope.copies.copy) + 1}` : ''}` : 'Steps';

  const laneRows = (nodes: LaneNode[], depth: number, step: Slug, parent: string): ReactElement[] =>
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
            <button type="button" className={`x-row${on ? ' is-on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => onSel({ step, lane: l.id })} title={l.title}>
              <span className={`x-g is-${w.tone}`} title={w.word}>
                <Icon name={w.icon} size={14} />
                <span className="sr">{w.word}: </span>
              </span>
              <span className="x-n">
                {nameOf(l, scope.run.lanes)}
                {l.title && depth > 0 ? <span className="x-t"> · {l.title}</span> : null}
              </span>
              {l.state === 'waiting' ? <span className="x-tag is-needs">asks</span> : c.total ? <span className="x-tag">+{c.total}</span> : null}
            </button>
          </li>,
          ...laneRows(n.kids, depth + 1, step, l.id),
        ];
      });
    });

  return (
    <nav className="fb-rtree" aria-label="Steps and who works in them">
      <button type="button" className={`x-voice${'voice' in sel ? ' is-on' : ''}`} aria-current={'voice' in sel ? 'true' : undefined} onClick={() => onSel({ voice: 'run' })}>
        {runVoiceName(engine)}
      </button>
      <h3 className="x-h">{level}</h3>
      <ol className="x-steps">
        {steps.map((s) => {
          const b = scope.states.get(s.id);
          const w = blockWord(b);
          const on = stepId === s.id && !laneId;
          const tree = s.kind === 'agent' || s.kind === 'script' || s.kind === 'check' ? laneTree(scope.run.lanes, `${scope.wf.id}.${s.id}`) : [];
          const tag = stepTag(s, b, scope);
          const showLanes = tree.length > 0 && (stepId === s.id || b?.state === 'running' || b?.state === 'needs-you');
          return (
            <li key={s.id} className={`x-step is-${b?.state ?? 'idle'}`} data-key={`${scope.wf.id}.${s.id}`}>
              <button
                type="button"
                className={`x-row${on ? ' is-on' : ''}`}
                aria-current={on ? 'true' : undefined}
                onClick={() => (s.kind === 'workflow' ? onOpen([...scope.path, { block: s.id }]) : onSel({ step: s.id }))}
                title={`${STEP[s.kind].word} · ${w.word}${s.kind === 'workflow' ? ' · opens it' : ''}`}
              >
                <TypeIcon kind={{ step: s.kind }} size={14} />
                <span className="x-n">{s.name}</span>
                {tag ? (
                  <span className={`x-tag${b?.state === 'needs-you' ? ' is-needs' : ''}`}>{tag}</span>
                ) : b && b.state !== 'idle' ? (
                  <span className={`x-g is-${w.tone}`} title={w.word}>
                    <Icon name={w.icon} size={14} />
                    <span className="sr">{w.word}</span>
                  </span>
                ) : null}
              </button>
              {showLanes ? <ol className="x-lanes">{laneRows(tree.filter((n) => n.lane.kind === 'agent'), 0, s.id, s.id)}</ol> : null}
            </li>
          );
        })}
      </ol>
      {talks.length ? (
        <>
          <h3 className="x-h">Side talks</h3>
          <ol className="x-talks">
            {talks.map((t) => (
              <li key={t.id}>
                <button type="button" className="x-row" onClick={() => onTalk(t.id)}>
                  <Icon name="chats" size={14} />
                  <span className="x-n">{t.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </nav>
  );
}

/* ─────────── middle: the selection itself ─────────── */

function Middle(p: WorkspaceProps & { scope: Scope; sel: Sel; step: Step | undefined; onLane: (lane: string) => void; onSel: (s: Sel) => void; onOpen: (id: Slug) => void }) {
  const { scope, sel, step, run, now } = p;
  const names = useMemo(() => new Map((run.lanes ?? []).map((l) => [l.id, voiceName(l)] as const)), [run.lanes]);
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
  const voice = lane?.id ?? '';
  const shown = [...(p.older?.[voice] ?? []), ...p.lines.filter((l) => (l.lane ?? '') === voice)];

  let body: ReactElement;
  let to: Recipient;
  if ('voice' in sel || !step) {
    body = shown.length ? <Story lines={shown} steps={run.steps} names={names} onOpen={p.onLane} /> : <EmptyState inline icon="chats">Nothing said yet.</EmptyState>;
    to = { kind: 'run' };
  } else if (lane) {
    const own = items.filter((i) => i.lane === lane.id);
    body = (
      <>
        <TaskHead who={[...up].reverse().concat(lane).map((x) => nameOf(x, run.lanes)).join(' › ')} step={step.name} line={lane.title} />
        {shown.length ? <Lines lines={shown} onOpen={p.onLane} names={names} steps={run.steps} /> : <EmptyState inline icon="chats">{lane.state === 'running' ? 'Working. Nothing said yet.' : 'Nothing said.'}</EmptyState>}
        <Cards items={[...own, ...loose]} {...p} />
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
  } else if (step.kind === 'workflow') {
    const b = scope.states.get(step.id);
    body = (
      <div className="fb-rgate">
        <p className="x-q">{step.name} runs a workflow of its own.</p>
        <p className="x-quiet">{[blockWord(b).word, b?.progress ? progressWord(b.progress) : ''].filter(Boolean).join(' · ')}</p>
        <Cards items={items} {...p} />
        <p>
          <Button size="md" onClick={() => p.onOpen(step.id)}>
            Open {step.name}
          </Button>
        </p>
      </div>
    );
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
        <ul className="fb-ragents" aria-label={`Who works in ${step.name}`}>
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
      {elsewhere.length ? (
        <ul className="x-else" aria-label="Also needs you">
          {elsewhere.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className="x-row"
                onClick={() => {
                  if (i.lane) return p.onLane(i.lane);
                  const id = i.key?.split('.')[1];
                  if (id && scope.wf.steps.some((s) => s.id === id) && i.key?.startsWith(`${scope.wf.id}.`)) p.onSel({ step: id });
                  else p.onSel({ voice: 'run' });
                }}
              >
                <Icon name="message" size={14} /> {i.step ?? 'The run'} needs you <span className="x-q">· {i.question.split('\n')[0]}</span>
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
          <div className="x-scroll" tabIndex={0} aria-label={step?.name}>
            {body}
          </div>
        </div>
      )}
      <Compose run={run} to={to} onParent={(l) => p.onLane(l.id)} />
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
        <NeedsCard key={it.id} item={it} now={now} primary={i === 0} onFile={onFile} onAbandon={onAbandon} onTalk={(item) => onTalk({ item })} />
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

/** A script's own view: its command, its output so far (the log's last lines), read again while it runs. */
function ScriptView({ scope, step, now }: { scope: Scope; step: Step; now: number }) {
  const own = `${scope.wf.id}.${step.id}`;
  const lane = [...(scope.run.lanes ?? [])].reverse().find((l) => l.kind === 'script' && l.key === own);
  const [text, setText] = useState<string | undefined>();
  const running = lane?.state === 'running';
  const path = `.work/runs/${scope.run.runId}/output/${lane?.key ?? own}.log`;
  useEffect(() => {
    let live = true;
    const read = () =>
      readRunFile(scope.run.rid, path)
        .then((f) => live && !f.dir && setText(f.text))
        .catch(() => live && setText(undefined));
    void read();
    if (!running) return () => void (live = false);
    const t = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [scope.run.rid, path, running]);
  const tail = (text ?? '').split(/\r?\n/).filter((l) => !/^::progress\b/.test(l)).slice(-40);
  const cmd = lane ? `${lane.who}${lane.title ? ` ${lane.title}` : ''}` : 'script' in step ? step.script : '';
  return (
    <div className="fb-rscript">
      <p className="x-cmd">
        <TypeIcon kind={{ step: step.kind }} size={14} /> {step.name}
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
      <p className="x-q">{'question' in step ? step.question : step.name}</p>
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
    </div>
  );
}

function EndView({ scope, step }: { scope: Scope; step: Step }) {
  const b = scope.states.get(step.id);
  const w = blockWord(b);
  const files = outputsOf(b?.rows ?? []);
  return (
    <div className="fb-rgate">
      <p className="x-q">{b?.state === 'done' ? 'The run reached its end.' : 'The run has not reached its end.'}</p>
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

type Recipient = { kind: 'run'; why?: string } | { kind: 'lane'; lane: Lane; name: string } | { kind: 'view'; parent: Lane; name: string };

function Compose({ run, to, onParent }: { run: RunView; to: Recipient; onParent: (l: Lane) => void }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<{ tone: 'ok' | 'wait' | 'failed'; text: string } | undefined>();
  const engine = engineOf(run);
  if (isFinished(run.state)) return null;
  if (to.kind === 'view')
    return (
      <div className="x-tcompose is-view">
        <span className="x-hint">View only: an agent another agent started takes its messages from it.</span>
        <Button size="md" onClick={() => onParent(to.parent)}>
          Message {to.name}
        </Button>
      </div>
    );
  const lane = to.kind === 'lane' ? to.lane : undefined;
  const who = to.kind === 'lane' ? to.name : engine ? 'the run' : 'the orchestrator';
  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      const r = await messageRun(run.rid, t, false, lane?.id);
      setText('');
      setSaid(r === 'queued' ? { tone: 'wait', text: 'Waiting: it reaches the run when its current turn ends.' } : { tone: 'ok', text: r === 'delivered' ? `Delivered to ${who}.` : `Sent to ${who}.` });
    } catch (e) {
      setSaid({ tone: 'failed', text: `Not sent: ${(e as Error).message}` });
    } finally {
      setSending(false);
    }
  };
  const hint = said?.text ?? (engine && lane ? agentHint(run.state, who, !!run.answersNow) : messageHint(run.state, lane ? who : undefined, run.answersNow, false));
  return (
    <form className="x-tcompose" onSubmit={(e) => (e.preventDefault(), void send())}>
      <div className="x-to">
        <span className="x-chip">To: {who}</span>
        <textarea
          className="fb-input fb-area"
          rows={1}
          aria-label={`Message to ${who}`}
          placeholder={to.kind === 'run' && to.why ? `${to.why} Message the run` : lane?.state === 'waiting' ? 'Answer its question' : `Message ${who}`}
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
        <Button type="submit" size="md" disabled={sending || !text.trim()} title="Enter sends · Shift+Enter for a new line">
          Send
        </Button>
      </div>
      <span className={`x-hint${said ? ` is-${said.tone}` : ''}`} role="status">
        {hint}
      </span>
    </form>
  );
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
    <aside className="fb-rstat" aria-label={`${step.name}: its status`}>
      <p className="x-kind">{STEP[step.kind].word}</p>
      <h2 className="x-name">
        <span className={`x-g is-${w.tone}`} title={w.word}>
          <Icon name={w.icon} size={14} />
        </span>
        {step.name}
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
                    <Icon name={jw.icon} size={14} className={`x-g is-${jw.tone}`} /> {j.name}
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
                  <TypeIcon kind={{ step: n.step.kind }} size={14} /> {n.loop ? `on ${n.loop.when ?? 'fail'}, back to ${n.step.name}${n.loop.max ? ` (at most ${n.loop.max} tries)` : ''}` : n.step.name}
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
      <h2 className="x-name">{run.title ?? run.workflow}</h2>
      <p className="x-quiet">{`Started ${clock(run.startedAt, now)} · ${between(run.startedAt, run.endedAt, now)}`}</p>
      {run.files.length ? (
        <Section title="Files">
          <p className="x-line">{run.files.length} written so far</p>
        </Section>
      ) : null}
    </aside>
  );
}
