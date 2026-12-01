/**
 * The run page's hero (docs/runs-progress.md): the run as a short plan, top to bottom, cut into
 * phases; each step a row with what happened, opening to what runs inside it. The workflow's graph
 * is one press away. When the run's version is no longer kept in this browser, the step list
 * takes its place.
 */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MiniGraph } from '../home/MiniGraph';
import { EmptyState } from '../ui';
import { Icon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { useVersions, versionOf } from '../store/versions';
import type { RunView, StepRow } from './api';
import { badgeOf, blockOfKey, nestedIds, blockStates, blockWord, defaultPick, progressWord, pulseOf, workflowOf, type BlockRun, type BlockState, type RowWithOutputs, type RunWithVersion } from './graph';
import { BLOCK_STATE, between, stepWord, triesWord } from './words';
import { judgedBy, openPhases, phaseOfBlock, phasesOf, phaseShare, phaseState, retryWord, type Phase, type ProgressStep } from './progress';
import { activityBadge, foldProofs, laneCounts, lanesOf, laneSays, laneTime, proofName, tallyWords, uncovered } from './activity';
import type { Lane, Tally } from './api';
import { TypeIcon } from '../ui/Icon';
import { PICK_EVENT, showVoice } from './Transcript';
import { pastOf } from './NeedsCard';
import { missingWord, OUT_WORD, outputsOf } from './outputs';
import { copiesWord, copyAt, copyRun, copySetOf, copyState, lastPass, runnerOf, stripRows } from './copies';
import type { CopyPass, CopyRow, CopySet } from './api';

/** The step's time: "running 3 min" while it runs ("waiting" while it needs you), else how long it took. */
export function stepTime(s: StepRow, now: number): string {
  if (!s.startedAt) return '';
  if (s.stopped) return s.endedAt ? `ran ${between(s.startedAt, s.endedAt, now)}` : '';
  if (s.waiting && !s.endedAt) return `waiting ${between(s.startedAt, undefined, now)}`;
  if (s.status === 'start') return `running ${between(s.startedAt, undefined, now)}`;
  return s.endedAt ? between(s.startedAt, s.endedAt, now) : '';
}

/**
 * Whether these agents wait on you. An open question names its agent; an agent marked waiting counts
 * only when the app has no record of its question, since once you answered its mark can lag until
 * its next turn ("reply sent" meanwhile). `live` counts the others still at work.
 */
export function waitOf(run: Pick<RunView, 'items'> & { state?: RunView['state'] }, lanes: Array<Pick<Lane, 'id' | 'state' | 'seenAt'>>): { asks: boolean; since?: string; replied: boolean; live: number } {
  // A run that ended waits on nobody: its open questions expired, its marks stay as they were.
  if (run.state && run.state !== 'running' && run.state !== 'needs-you') return { asks: false, replied: false, live: 0 };
  const ids = new Set(lanes.map((l) => l.id));
  const qs = run.items.filter((i) => i.kind === 'question' && !!i.lane && ids.has(i.lane));
  const open = qs.filter((i) => !i.answered && !i.expired);
  const asked = new Set(open.map((i) => i.lane!));
  const known = new Set(qs.map((i) => i.lane!));
  // Its latest question, answered by you: the reply is on its way.
  const latest = (id: string) => qs.filter((i) => i.lane === id).sort((a, b) => a.since.localeCompare(b.since)).at(-1);
  const marked = lanes.filter((l) => l.state === 'waiting' && !known.has(l.id));
  const replied = lanes.some((l) => l.state === 'waiting' && !asked.has(l.id) && !!latest(l.id)?.answered);
  const since = [...open.map((i) => i.since), ...marked.map((l) => l.seenAt).filter((x): x is string => !!x)].sort()[0];
  const waiting = new Set([...asked, ...marked.map((l) => l.id)]);
  const live = lanes.filter((l) => l.state === 'running' && !waiting.has(l.id)).length;
  return { asks: waiting.size > 0, ...(since ? { since } : {}), replied: replied && !waiting.size, live };
}

/**
 * A step whose agent asked you something waits on you, not on its work: "needs you · waiting 7 min",
 * from the open question (else from when the agent last spoke), with "· 1 live" when another agent
 * of it still works. "reply sent" once you answered, until the agent picks it up. Undefined otherwise,
 * and always once the run has ended.
 */
export function askTime(run: Pick<RunView, 'items'> & { state?: RunView['state'] }, lanes: Array<Pick<Lane, 'id' | 'state' | 'seenAt'>>, now: number): string | undefined {
  const w = waitOf(run, lanes);
  const live = w.live ? ` · ${w.live} live` : '';
  if (w.replied) return `${REPLY_SENT}${live}`;
  if (!w.asks) return undefined;
  return `${w.since ? `needs you · waiting ${between(w.since, undefined, now)}` : 'needs you'}${live}`;
}

const REPLY_SENT = 'reply sent';
/** The words say the agent waits on you (not "reply sent"). */
const asksYou = (t: string | undefined): boolean => !!t && !t.startsWith(REPLY_SENT);

/** Every agent of a block, the ones of its nested workflows too. */
export function blockLanes(doc: WorkflowFile, wf: Workflow, id: Slug, run: Pick<RunView, 'lanes'>): Lane[] {
  const step = wf.steps.find((s) => s.id === id);
  const own = lanesOf(run.lanes, `${wf.id}.${id}`);
  if (step?.kind !== 'workflow') return own;
  const subs = nestedIds(doc, step.workflow);
  return [...own, ...(run.lanes ?? []).filter((l) => subs.has(l.key.split('.')[0]!) && !own.includes(l))];
}

/** A phase's agents: of its steps and the checks that judge them. */
const phaseLanes = (doc: WorkflowFile, wf: Workflow, p: Phase, run: Pick<RunView, 'lanes'>): Lane[] =>
  p.steps.flatMap((s) => [s.step.id, ...s.checks.map((c) => c.id)]).flatMap((id) => blockLanes(doc, wf, id, run));

/** A block's time: from its first start to its last end, or "running 3 min" while it goes on. */
export function blockTime(b: BlockRun, now: number): string {
  const starts = b.rows.filter((r) => r.startedAt).map((r) => Date.parse(r.startedAt!));
  if (!starts.length) return '';
  const from = new Date(Math.min(...starts)).toISOString();
  if (b.state === 'needs-you') return `waiting ${between(b.rows.find((r) => r.waiting)?.startedAt ?? from, undefined, now)}`;
  if (b.state === 'running') return `running ${between(from, undefined, now)}`;
  if (b.state === 'stopped') {
    const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
    return ends.length ? `ran ${between(from, Math.max(...ends), now)}` : '';
  }
  const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
  return ends.length ? between(from, Math.max(...ends), now) : '';
}

/** The step list (narrow screens, versions no longer kept): rows open their block when they can. */
export function Steps({ steps, now, onPick, picked }: { steps: StepRow[]; now: number; onPick?: (key: string) => void; picked?: (key: string) => boolean }) {
  if (!steps.length) return <EmptyState inline icon="idle">No steps have started yet.</EmptyState>;
  // The run's one pulse: the first running row.
  const pulse = steps.find((s) => s.status === 'start' && !s.waiting && !s.stopped)?.key;
  return (
    <ol className="fb-rsteps">
      {steps.map((s) => {
        const w = stepWord(s);
        const body = (
          <>
            <span className={`x-g is-${w.tone}${s.key === pulse ? ' is-pulse' : ''}`} aria-hidden>
              <Icon name={w.icon} size={14} />
            </span>
            <span className="x-w">{w.word}</span>
            <span className="x-n" style={s.depth ? { marginLeft: `calc(var(--sp-4) * ${s.depth})` } : undefined}>
              {s.name}
            </span>
            {s.tries ? <span className="x-try">{triesWord(s.tries)}</span> : null}
            {s.gate ? (
              <span className="x-gate">
                {s.gate.decision}
                {s.gate.comment ? ` · ‘${s.gate.comment}’` : ''}
              </span>
            ) : null}
            <span className="x-time">{stepTime(s, now)}</span>
          </>
        );
        return (
          <li key={s.key} className={`x-step is-${s.waiting ? 'waiting' : (s.status ?? 'none')}${onPick ? ' is-pick' : ''}${picked?.(s.key) ? ' is-sel' : ''}`}>
            {onPick ? (
              <button type="button" className="x-row" aria-pressed={!!picked?.(s.key)} onClick={() => onPick(s.key)}>
                {body}
              </button>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The container's width, for an SVG drawn in screen units. */
function useWidth(fallback: number): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** A tile's badge: a tally of tests, else the items done, else "3 running" when several agents work in it. */
const tileBadge = (wf: Workflow, id: Slug, b: BlockRun, run: Pick<RunView, 'lanes'>): string | undefined => {
  if (b.state === 'idle') return undefined;
  const lanes = lanesOf(run.lanes, `${wf.id}.${id}`);
  const tally = [...lanes].reverse().find((l) => l.tally)?.tally;
  // A block that ended without a file it should have written says so on its tile.
  if (b.state !== 'running' && b.state !== 'needs-you') {
    const missing = missingWord(b.rows);
    if (missing) return missing;
  }
  return (tally ? activityBadge([{ ...lanes[0]!, tally }]) : undefined) ?? badgeOf(b) ?? activityBadge(lanes);
};

const tileStates = (wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'lanes'>) =>
  new Map(
    wf.steps.flatMap((s) => {
      const b = states.get(s.id);
      if (!b) return [];
      const badge = tileBadge(wf, s.id, b, run);
      return [[s.id, { state: b.state, word: blockWord(b).word, ...(badge ? { badge } : {}) }] as const];
    }),
  );

/** A file of the step: a written one links; one still to come is a quiet ghost that says why, never a link to nothing. */
function Outputs({ rows, onFile, made }: { rows: RowWithOutputs[]; onFile: (p: string) => void; made?: boolean }) {
  const outputs = outputsOf(rows).filter((o) => !made || o.state === 'made' || o.state === 'missing');
  if (!outputs.length) return null;
  return (
    <ul className="x-outs" aria-label="Output files">
      {outputs.map((o) =>
        o.state === 'made' ? (
          <li key={o.path}>
            <button type="button" className="fb-link x-file" onClick={() => onFile(o.path)} title={o.path}>
              <Icon name="file" size={14} /> {o.path.split('/').pop()}
            </button>
          </li>
        ) : (
          <li key={o.path} className={`x-ghost is-${o.state}`} title={`${o.path}: ${OUT_WORD[o.state]}`}>
            <Icon name={o.state === 'missing' ? 'warn' : 'file'} size={14} /> <span className="x-fn">{o.path.split('/').pop()}</span> <span className="x-fw">{OUT_WORD[o.state]}</span>
          </li>
        ),
      )}
    </ul>
  );
}

/** The parts of a step only shown once it is open: what each worker does, items no worker covers, and a sub-workflow's own steps. */
function StepDetail({ doc, wf, ps, b, run, now, onFile, depth, plain }: { doc: WorkflowFile; wf: Workflow; ps: ProgressStep; b: BlockRun; run: RunView; now: number; onFile: (p: string) => void; depth: number; plain?: boolean }) {
  const { step } = ps;
  const key = `${wf.id}.${step.id}`;
  const own = b.rows.find((r) => r.key === key);
  const items = b.rows.filter((r) => r.kind === 'item' && r.key.startsWith(`${key}.`));
  const lanes = step.kind === 'workflow' ? [] : [...lanesOf(run.lanes, key), ...ps.checks.flatMap((c) => lanesOf(run.lanes, `${wf.id}.${c.id}`))];
  const rest = uncovered(items, lanes);
  const sub = step.kind === 'workflow' ? workflowOf(doc, step.workflow) : undefined;
  const gate = own?.gate;
  return (
    <div className="x-detail">
      {gate?.comment ? <p className="x-said">‘{gate.comment}’</p> : null}
      {/* A sub-workflow's own files come from its steps, which list them; here only what it wrote or missed. */}
      <Outputs rows={[own, ...items].filter((r): r is RowWithOutputs => !!r)} onFile={onFile} made={!!sub} />
      {lanes.length ? <Activity lanes={lanes} now={now} /> : null}
      {rest.length ? (
        <ol className="x-items" aria-label="Items">
          {rest.map((r) => {
            const iw = stepWord(r);
            return (
              <li key={r.key}>
                <span className={`x-g is-${iw.tone}`} aria-hidden>
                  <Icon name={iw.icon} size={14} />
                </span>
                <span className="x-w">{iw.word}</span>
                <span className="x-n">{r.name}</span>
                <span className="x-time">{stepTime(r, now)}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {sub && copySetOf(run, key) ? (
        <Copies doc={doc} wf={sub} set={copySetOf(run, key)!} run={run} now={now} onFile={onFile} depth={depth} />
      ) : sub && depth < 3 ? (
        <StepList doc={doc} wf={sub} run={run} now={now} onFile={onFile} depth={depth + 1} plain={plain} />
      ) : null}
    </div>
  );
}

/** The row that shows a block: a check's is the step it judges. */
const rowOf = (wf: Workflow, id: Slug | undefined): Slug | undefined => (id ? (judgedBy(wf).get(id) ?? id) : id);

/** Items as a thin bar, one segment each, in their state: "2 of 5" reads at a glance. */
function ItemBar({ rows }: { rows: StepRow[] }) {
  if (rows.length < 2) return null;
  return (
    <span className="x-ibar" aria-hidden>
      {rows.map((r) => (
        <i key={r.key} className={`is-${stepWord(r).tone}`} />
      ))}
    </span>
  );
}

/**
 * One step as a row: its state, name and who does it; its time; then on a second line only what
 * happened: the checks that judge it as marks, a loop that fired, the gate's decision, its files.
 * Pressing it opens what runs inside.
 */
function StepLine({ doc, wf, ps, states, run, now, onFile, depth, open, onToggle, pulse }: { doc: WorkflowFile; wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunView; now: number; onFile: (p: string) => void; depth: number; open: boolean; onToggle: () => void; pulse: boolean }) {
  const { step } = ps;
  const b = states.get(step.id);
  if (!b) return null;
  const key = `${wf.id}.${step.id}`;
  const w = blockWord(b);
  const own = b.rows.find((r) => r.key === key);
  const items = b.rows.filter((r) => r.kind === 'item' && r.key.startsWith(`${key}.`));
  const retry = retryWord(wf, [own, ...items].filter((r): r is StepRow => !!r), b.state);
  const time = blockTime(b, now);
  const who = step.kind === 'agent' ? step.agent : STEP[step.kind].word;
  const made = outputsOf([own, ...items].filter((r): r is RowWithOutputs => !!r)).filter((o) => o.state === 'made' || o.state === 'missing');
  const marks = ps.checks.map((c) => ({ c, b: states.get(c.id) }));
  const tally = [...lanesOf(run.lanes, key), ...ps.checks.flatMap((c) => lanesOf(run.lanes, `${wf.id}.${c.id}`))].reverse().find((l) => l.tally && l.state === 'running')?.tally;
  // It opens only when there is more to see: who works in it, its files, its items, its own steps, what was said.
  const lanes = step.kind === 'workflow' ? [] : [...lanesOf(run.lanes, key), ...ps.checks.flatMap((c) => lanesOf(run.lanes, `${wf.id}.${c.id}`))];
  // A nested workflow's agents count too: one asking inside it makes this row need you.
  const asks = askTime(run, step.kind === 'workflow' ? blockLanes(doc, wf, step.id, run) : lanes, now);
  const facts = [b.progress && b.state !== 'idle' ? progressWord(b.progress) : '', asks ?? time].filter(Boolean).join(' · ');
  // An agent of it asked you something: the step needs you (its glyph says so too).
  const sw = asksYou(asks) && b.state === 'running' ? BLOCK_STATE['needs-you'] : w;
  const hasMore = b.state !== 'idle' && b.rows.length > 0 && (step.kind === 'workflow' || lanes.length > 0 || items.length > 0 || !!own?.gate?.comment || outputsOf([own, ...items].filter((r): r is RowWithOutputs => !!r)).some((o) => o.state !== 'made'));
  const second = marks.length || retry || own?.gate || made.length || items.length > 1 || tally || b.state === 'stopped';
  return (
    <li className={`x-st is-${b.state}${open ? ' is-open' : ''}`} data-key={key}>
      <button type="button" className="x-row" aria-expanded={hasMore ? open : undefined} disabled={!hasMore} onClick={onToggle}>
        <span className={`x-g is-${sw.tone}${pulse && sw === w ? ' is-pulse' : ''}`} title={sw.word}>
          <Icon name={sw.icon} size={16} />
          <span className="sr">{sw.word}: </span>
        </span>
        <span className="x-n">{step.name}</span>
        <span className={`x-who is-${step.kind}`}>
          <TypeIcon kind={{ step: step.kind }} size={14} />
          {who}
        </span>
        <span className="x-time">{facts}</span>
        {hasMore ? <Icon name="caret" size={14} className="x-chev" /> : <span />}
      </button>
      {second ? (
        <div className="x-line">
          {items.length > 1 ? <ItemBar rows={items} /> : null}
          {marks.map(({ c, b: cb }) => {
            const cw = BLOCK_STATE[cb?.state ?? 'idle'];
            return (
              <span key={c.id} className={`x-mark is-${cw.tone}`} title={`${c.name}: ${cw.word}`}>
                <Icon name={cw.icon} size={14} />
                <span className="sr">{cw.word}: </span>
                {c.name}
              </span>
            );
          })}
          {tally ? <span className="x-tw">{tallyWords(tally)}</span> : null}
          {retry ? (
            <span className="x-retry">
              <Icon name="retry" size={14} /> {retry}
            </span>
          ) : null}
          {own?.gate ? <span className="x-dec">{pastOf(own.gate.decision)}</span> : null}
          {b.state === 'stopped' ? <span className="x-stop">{w.word}</span> : null}
          {/* Open, its files are listed below with the rest: each file once. */}
          {(open && hasMore ? [] : made).map((o) =>
            o.state === 'made' ? (
              <button key={o.path} type="button" className="fb-link x-file" onClick={() => onFile(o.path)} title={o.path}>
                <Icon name="file" size={14} /> {o.path.split('/').pop()}
              </button>
            ) : (
              <span key={o.path} className="x-ghost is-missing" title={`${o.path}: ${OUT_WORD.missing}`}>
                <Icon name="warn" size={14} /> {o.path.split('/').pop()} {OUT_WORD.missing}
              </span>
            ),
          )}
        </div>
      ) : null}
      {open && hasMore ? <StepDetail doc={doc} wf={wf} ps={ps} b={b} run={run} now={now} onFile={onFile} depth={depth} /> : null}
    </li>
  );
}

/** The steps of one workflow as rows (a sub-workflow's, inside its row): one open at a time, the one at work first. */
function StepList({ doc, wf, run, now, onFile, depth, picked, plain }: { doc: WorkflowFile; wf: Workflow; run: RunView; now: number; onFile: (p: string) => void; depth: number; picked?: { id: Slug; n: number }; plain?: boolean }) {
  const states = useMemo(() => blockStates(doc, wf.id, run), [doc, wf, run]);
  const rows = useMemo(() => phasesOf(wf, states, run).flatMap((p) => p.steps), [wf, states, run]);
  const [open, setOpen] = useState<Slug | null | undefined>();
  const pulse = depth ? pulseOf(wf, states, run) : undefined;
  // A check is a mark on the step it judges: picking it opens that step.
  const auto = rowOf(wf, defaultPick(wf, states, run));
  const cur = open === undefined ? auto : open;
  return (
    <ol className={`fb-rlist${depth && !plain ? ' is-nested' : ''}`} aria-label={depth ? `${wf.name}: its steps` : undefined}>
      {rows.map((ps) => (
        <StepLine key={ps.step.id} doc={doc} wf={wf} ps={ps} states={states} run={run} now={now} onFile={onFile} depth={depth} open={(picked?.id ?? cur) === ps.step.id} pulse={pulse === ps.step.id} onToggle={() => setOpen((o) => ((o === undefined ? auto : o) === ps.step.id ? null : ps.step.id))} />
      ))}
    </ol>
  );
}

/** A tally as words, with a thin bar only when the total is known (no guessed percentages). */
function TallyLine({ t }: { t: Tally }) {
  const seg = (n: number | undefined, cls: string) => (t.total && n ? <span className={cls} style={{ flexGrow: n }} /> : null);
  const left = t.total ? t.total - t.done : 0;
  return (
    <div className="x-tally">
      {t.total ? (
        <span className="x-bar" aria-hidden>
          {seg(t.failed, 'is-failed')}
          {seg(t.passed ?? (t.failed === undefined ? t.done : undefined), 'is-done')}
          {seg(t.skipped, 'is-skip')}
          {left > 0 ? <span className="is-left" style={{ flexGrow: left }} /> : null}
        </span>
      ) : null}
      <span className="x-tw">{tallyWords(t)}</span>
    </div>
  );
}

/**
 * Who works inside the block and what each one is doing (docs/runs-activity.md): one row per
 * agent or script, its state as glyph + word, what it was asked, what it does now (or what it
 * reported), its time. A running row that has been silent for a while says "quiet".
 */
function Activity({ lanes: all, now }: { lanes: Lane[]; now: number }) {
  // Rule proofs are marks on the agent that ran them, not rows of their own (unless one fails).
  const lanes = foldProofs(all);
  const counts = lanes.length > 1 ? laneCounts(lanes) : '';
  // A fan-out runs one agent many times: name it once, above, not on every row.
  const one = lanes.length > 1 && lanes.every((l) => l.who === lanes[0]!.who && l.kind === lanes[0]!.kind) ? lanes[0]! : undefined;
  const whoIcon = (l: Lane) => <TypeIcon kind={l.kind === 'agent' ? { entity: 'agent' } : { step: 'script' }} size={14} />;
  return (
    <section className={`fb-ract${one ? ' is-one' : ''}`} aria-label="Activity">
      <h4 className="x-cap">
        Activity
        {one ? ' · ' : null}
        {one ? (
          <span className="x-who">
            {whoIcon(one)}
            {one.who} on {lanes.length} tasks
          </span>
        ) : null}
        {counts ? <span className="x-counts"> · {counts}</span> : null}
      </h4>
      <ol>
        {lanes.map((l) => {
          const w = BLOCK_STATE[l.state === 'waiting' ? 'needs-you' : l.state];
          const t = laneTime(l, now);
          const says = laneSays(l);
          return (
            <li key={l.id} className={`x-lane is-${l.state}`}>
              <span className={`x-g is-${w.tone}`} title={w.word} aria-hidden>
                <Icon name={w.icon} size={14} />
              </span>
              {one ? null : (
                <span className="x-who">
                  {whoIcon(l)}
                  {l.who}
                </span>
              )}
              {l.id.startsWith('a-') ? (
                <button type="button" className="fb-link x-what" onClick={() => showVoice(l.id)} title="Show its transcript">
                  {l.title ?? l.who}
                </button>
              ) : (
                <span className="x-what">{l.title ?? ''}</span>
              )}
              <span className="x-time">
                <span className="sr">{w.word} · </span>
                {l.tools ? `${l.tools} tools · ` : ''}
                <span className={t.quiet ? 'is-quiet' : undefined} title={t.quiet ? 'No sign of life lately' : undefined}>
                  {t.text}
                </span>
              </span>
              {says ? (
                <span className={`x-now${l.state === 'running' && l.now ? ' is-live' : ''}`} title={says}>
                  {says}
                </span>
              ) : null}
              {l.proofs?.length ? (
                <span className="x-proofs" aria-label="Rules it proved">
                  {l.proofs.map((p) => {
                    const pw = BLOCK_STATE[p.state === 'waiting' ? 'needs-you' : p.state];
                    return (
                      <span key={p.id} className={`x-proof is-${pw.tone}`} title={`${p.who}: ${pw.word}`}>
                        <Icon name={pw.icon} size={14} />
                        <span className="sr">{pw.word}: </span>
                        {proofName(p)}
                      </span>
                    );
                  })}
                </span>
              ) : null}
              {l.tally ? <TallyLine t={l.tally} /> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The phases as one strip: a segment each, as wide as its steps, filled as far as it got. */
function Strip({ phases, states, asks }: { phases: Phase[]; states: Map<Slug, BlockRun>; asks: (p: Phase) => boolean }) {
  return (
    <div className="x-strip" aria-hidden>
      {phases.map((p) => {
        const st: BlockState = asks(p) ? 'needs-you' : phaseState(p, states);
        return (
          <span key={p.id} className={`x-seg is-${BLOCK_STATE[st].tone}${st === 'idle' ? '' : ' is-on'}`} style={{ flexGrow: Math.max(1, p.steps.length) }}>
            <i>
              <b style={{ width: `${Math.round(phaseShare(p, states) * 100)}%` }} />
            </i>
            <span className="x-pn">{p.name}</span>
          </span>
        );
      })}
    </div>
  );
}

/** A folded phase's one line: the files it wrote and how its gate was decided. */
function phaseSum(p: Phase, wf: Workflow, states: Map<Slug, BlockRun>): string {
  const rows = p.steps.flatMap((s) => states.get(s.step.id)?.rows ?? []);
  const files = outputsOf(rows.filter((r) => r.key.split('.').length === 2) as RowWithOutputs[]).filter((o) => o.state === 'made').map((o) => o.path.split('/').pop()!);
  const gates = p.steps.map((s) => rows.find((r) => r.key === `${wf.id}.${s.step.id}`)?.gate?.decision).filter((d): d is string => !!d).map(pastOf);
  const shown = files.length > 2 ? [...files.slice(0, 2), `+${files.length - 2}`] : files;
  return [...shown, ...gates].join(' · ');
}

/**
 * The run page's hero (docs/runs-progress.md): the run as a short plan, top to bottom. A strip of
 * phases, then each phase with its steps; the phases at work open, the finished ones fold to one
 * line. The workflow's graph is one press away, under "Show workflow". Below 600 px it is the same.
 * When the run's version is no longer kept here, the step list takes its place.
 */
export function RunGraph({ run, now, onFile }: { run: RunWithVersion; now: number; onFile: (path: string) => void }) {
  const versions = useVersions();
  const kept = run.version !== undefined ? versionOf(versions, run.version) : undefined;
  const doc = kept?.doc;
  const wf = doc ? workflowOf(doc, run.workflowId ?? doc.root) : undefined;
  const states = useMemo(() => (doc && wf ? blockStates(doc, wf.id, run) : undefined), [doc, wf, run]);
  const phases = useMemo(() => (wf && states ? phasesOf(wf, states, run) : []), [wf, states, run]);
  const auto = useMemo(() => (states ? openPhases(phases, states) : new Set<string>()), [phases, states]);
  const [toggled, setToggled] = useState<Map<string, boolean>>(new Map());
  const [picked, setPicked] = useState<{ id: Slug; n: number } | undefined>();
  const [graph, setGraph] = useState(false);
  const [ref, width] = useWidth(816);
  const box = useRef<HTMLDivElement | null>(null);
  const pick = (id: Slug) => {
    const p = phaseOfBlock(phases, id);
    if (p) setToggled((m) => new Map(m).set(p.id, true));
    const row = p?.steps.find((s) => s.step.id === id || s.checks.some((c) => c.id === id))?.step.id;
    if (row) setPicked((x) => ({ id: row, n: (x?.n ?? 0) + 1 }));
    requestAnimationFrame(() => box.current?.querySelector(`[data-key="${wf?.id}.${row}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  // A step's header in the transcript asks for its block here.
  useEffect(() => {
    const on = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      const id = states ? blockOfKey(states).get(key) : undefined;
      if (id) pick(id);
    };
    window.addEventListener(PICK_EVENT, on);
    return () => window.removeEventListener(PICK_EVENT, on);
  });

  if (!doc || !wf || !states) {
    return (
      <div className="fb-rgraph is-list">
        {run.version !== undefined ? <p className="x-quiet x-note">{`v${run.version} is no longer kept here, so its steps show as a list.`}</p> : null}
        <Steps steps={run.steps} now={now} />
      </div>
    );
  }
  const many = phases.length > 1;
  const isOpen = (p: Phase) => !many || (toggled.get(p.id) ?? auto.has(p.id));
  const pulse = pulseOf(wf, states, run);
  return (
    <div className="fb-rgraph fb-rprog" data-run-graph="" ref={box}>
      {many ? <Strip phases={phases} states={states} asks={(p) => { const a = phaseState(p, states) === 'running' ? askTime(run, phaseLanes(doc, wf, p, run), now) : undefined; return asksYou(a); }} /> : null}
      <ol className="x-phases">
        {phases.map((p) => {
          const st0 = phaseState(p, states);
          // An agent in it asked you something: the heading says so, folded or not.
          const asks = st0 === 'running' ? askTime(run, phaseLanes(doc, wf, p, run), now) : undefined;
          const st: BlockState = asksYou(asks) ? 'needs-you' : st0;
          const w = BLOCK_STATE[st];
          const open = isOpen(p);
          const all: BlockRun = { state: st0, rows: p.steps.flatMap((s) => [s.step, ...s.checks]).flatMap((s) => states.get(s.id)?.rows ?? []) };
          const wb = p.workflow ? states.get(p.steps[0]!.step.id) : undefined;
          const time = [wb?.progress && st !== 'idle' ? progressWord(wb.progress) : '', asks ?? blockTime(all, now)].filter(Boolean).join(' · ');
          const sum = !open && st === 'done' ? phaseSum(p, wf, states) : '';
          return (
            <li key={p.id} className={`x-phase is-${st}${open ? ' is-open' : ''}`}>
              {many ? (
                <button type="button" className="x-ph" aria-expanded={open} onClick={() => setToggled((m) => new Map(m).set(p.id, !open))}>
                  <span className={`x-g is-${w.tone}`} title={w.word}>
                    <Icon name={w.icon} size={16} />
                    <span className="sr">{w.word}: </span>
                  </span>
                  <span className="x-pn">{p.name}</span>
                  <span className="x-sum">{sum}</span>
                  <span className="x-time">{time}</span>
                  <Icon name="caret" size={14} className="x-chev" />
                </button>
              ) : null}
              {open && p.workflow ? (
                <div className="x-wfbody">
                  <WorkflowPhase doc={doc} wf={wf} ps={p.steps[0]!} states={states} run={run} now={now} onFile={onFile} />
                </div>
              ) : open ? (
                <ol className="fb-rlist">
                  {p.steps.map((ps) => (
                    <PhaseStep key={ps.step.id} doc={doc} wf={wf} ps={ps} states={states} run={run} now={now} onFile={onFile} pulse={pulse === ps.step.id} picked={picked} />
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ol>
      <div className="x-foot">
        <button type="button" className="fb-link x-showwf" aria-expanded={graph} onClick={() => setGraph((g) => !g)}>
          <TypeIcon kind={{ step: 'workflow' }} size={14} /> {graph ? 'Hide workflow' : 'Show workflow'}
        </button>
      </div>
      {graph ? (
        <div className="x-hero" ref={ref}>
          <MiniGraph workflow={wf} width={width} height={Math.max(200, Math.min(320, width / 4))} node={30} labels states={tileStates(wf, states, run)} onPick={pick} pulse={pulse ?? null} label={`${wf.name}: its blocks and where the run is`} />
        </div>
      ) : null}
    </div>
  );
}

/** A sub-workflow phase: its loop and items, then its own steps as rows, with no second header. */
function WorkflowPhase({ doc, wf, ps, states, run, now, onFile }: { doc: WorkflowFile; wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunWithVersion; now: number; onFile: (p: string) => void }) {
  const b = states.get(ps.step.id);
  if (!b) return null;
  const key = `${wf.id}.${ps.step.id}`;
  const own = b.rows.find((r) => r.key === key);
  const items = b.rows.filter((r) => r.kind === 'item' && r.key.startsWith(`${key}.`));
  const retry = retryWord(wf, [own, ...items].filter((r): r is StepRow => !!r), b.state);
  return (
    <>
      {retry || items.length > 1 ? (
        <div className="fb-rlist">
          <div className="x-line">
            {items.length > 1 ? <ItemBar rows={items} /> : null}
            {retry ? (
              <span className="x-retry">
                <Icon name="retry" size={14} /> {retry}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="fb-rlist">
        <StepDetail doc={doc} wf={wf} ps={ps} b={b} run={run} now={now} onFile={onFile} depth={0} plain />
      </div>
    </>
  );
}

/** A top-level step: it opens by itself when it is the one at work, or when it was picked (graph, transcript). */
function PhaseStep(p: { doc: WorkflowFile; wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunWithVersion; now: number; onFile: (p: string) => void; pulse: boolean; picked?: { id: Slug; n: number } }) {
  const auto = rowOf(p.wf, defaultPick(p.wf, p.states, p.run)) === p.ps.step.id;
  // Mounted by a pick (its phase was folded): open at once.
  const [open, setOpen] = useState<boolean | undefined>(p.picked?.id === p.ps.step.id ? true : undefined);
  const [seen, setSeen] = useState(p.picked?.n);
  if (p.picked && p.picked.n !== seen) {
    setSeen(p.picked.n);
    setOpen(p.picked.id === p.ps.step.id ? true : open);
  }
  const isOpen = open ?? auto;
  return <StepLine {...p} depth={0} open={isOpen} onToggle={() => setOpen(!isOpen)} />;
}

/**
 * A block that runs a nested workflow once per item (docs/runs-copies.md): one row per copy, named
 * by its item, with a strip of its steps and where it is; opening a copy shows its own steps, the
 * same rows as anywhere else. "By step" is the other lens: each step with every copy's mark.
 * Earlier passes (a loop ran the block again) fold under the latest.
 */
function Copies({ doc, wf, set, run, now, onFile, depth }: { doc: WorkflowFile; wf: Workflow; set: CopySet; run: RunView; now: number; onFile: (p: string) => void; depth: number }) {
  const [by, setBy] = useState<'item' | 'step'>('item');
  const last = lastPass(set);
  const earlier = set.passes.slice(0, -1).reverse();
  const n = last.copies.length;
  return (
    <div className="fb-copies" data-copies={set.key}>
      <div className="x-cbar">
        <span className="x-cw">
          {set.passes.length > 1 ? `Pass ${last.n} · ` : ''}
          {n === 1 ? 'One copy' : `${n} copies`}, one per item · {copiesWord(last)}
        </span>
        {n > 1 ? (
          <span className="fb-seg is-small" role="group" aria-label="Show the copies">
            <button type="button" className={by === 'item' ? 'is-on' : ''} aria-pressed={by === 'item'} onClick={() => setBy('item')}>
              By item
            </button>
            <button type="button" className={by === 'step' ? 'is-on' : ''} aria-pressed={by === 'step'} onClick={() => setBy('step')}>
              By step
            </button>
          </span>
        ) : null}
      </div>
      {by === 'item' ? <CopyList doc={doc} wf={wf} set={set} pass={last} run={run} now={now} onFile={onFile} depth={depth} /> : <ByStep wf={wf} pass={last} run={run} />}
      {earlier.length ? (
        <details className="x-earlier">
          <summary>
            {earlier.length === 1 ? 'An earlier pass' : `${earlier.length} earlier passes`} · {plural(earlier.reduce((k, p) => k + p.copies.length, 0), 'copy', 'copies')}
          </summary>
          {earlier.map((p) => (
            <div key={p.n} className="x-pass">
              <div className="x-cw">
                Pass {p.n} · {copiesWord(p)}
              </div>
              <CopyList doc={doc} wf={wf} set={set} pass={p} run={run} now={now} onFile={onFile} depth={depth} past />
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function CopyList({ doc, wf, set, pass, run, now, onFile, depth, past }: { doc: WorkflowFile; wf: Workflow; set: CopySet; pass: CopyPass; run: RunView; now: number; onFile: (p: string) => void; depth: number; past?: boolean }) {
  // One copy opens by itself: the one that needs you, else the only one.
  const st = pass.copies.map((c) => (past ? (c.status === 'done' ? 'done' : 'stopped') : copyState(c, run)));
  const auto = pass.copies.length === 1 ? pass.copies[0]!.id : pass.copies[st.findIndex((x) => x === 'needs-you')]?.id;
  const [open, setOpen] = useState<string | null | undefined>();
  const cur = open === undefined ? auto : open;
  return (
    <ol className="x-copies" aria-label={`${wf.name}: one copy per item`}>
      {pass.copies.map((c, i) => (
        <CopyLine key={c.id} doc={doc} wf={wf} set={set} c={c} state={st[i]!} run={run} now={now} onFile={onFile} depth={depth} open={cur === c.id} onToggle={() => setOpen(cur === c.id ? null : c.id)} />
      ))}
    </ol>
  );
}

function CopyLine({ doc, wf, set, c, state, run, now, onFile, depth, open, onToggle }: { doc: WorkflowFile; wf: Workflow; set: CopySet; c: CopyRow; state: BlockState; run: RunView; now: number; onFile: (p: string) => void; depth: number; open: boolean; onToggle: () => void }) {
  const w = BLOCK_STATE[state];
  const at = copyAt(c);
  const strip = stripRows(c);
  const time = stepTime({ key: c.id, name: c.label, kind: 'copy', depth: 0, ...(c.status ? { status: c.status } : {}), ...(c.startedAt ? { startedAt: c.startedAt } : {}), ...(c.endedAt ? { endedAt: c.endedAt } : {}), ...(state === 'stopped' ? { stopped: true as const } : {}) }, now);
  const where = state === 'done' ? '' : at ? at.name : '';
  const runner = runnerOf(run.lanes, set, c.id);
  const inner = useMemo(() => (open ? copyRun(run, set, c) : undefined), [open, run, set, c]);
  return (
    <li className={`x-copy is-${state}${open ? ' is-open' : ''}`} data-copy={c.id}>
      <button type="button" className="x-crow" aria-expanded={open} onClick={onToggle}>
        <span className={`x-g is-${w.tone}`} title={w.word}>
          <Icon name={w.icon} size={16} />
          <span className="sr">{w.word}: </span>
        </span>
        <span className="x-cid">{c.label}</span>
        <span className="x-ct">
          <span className="x-cn">{c.title ?? `Copy ${c.id}`}</span>
          {strip.length > 1 ? (
            <span className="x-ibar" aria-hidden>
              {strip.map((r) => (
                <i key={r.key} className={`is-${stepWord(r).tone}`} />
              ))}
            </span>
          ) : null}
        </span>
        <span className="x-time">{[where, time].filter(Boolean).join(' · ')}</span>
        <Icon name="caret" size={14} className="x-chev" />
      </button>
      {open && inner ? (
        <div className="x-cbody">
          <StepList doc={doc} wf={wf} run={inner} now={now} onFile={onFile} depth={depth + 1} plain />
          {runner ? (
            <button type="button" className="fb-link x-cvoice" onClick={() => showVoice(runner.id)}>
              <Icon name="message" size={14} /> What {c.label} did, in the transcript
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Each step of the nested workflow with every copy's mark on it: where is everything stuck? */
function ByStep({ wf, pass, run }: { wf: Workflow; pass: CopyPass; run: RunView }) {
  const rows = wf.steps.filter((s) => s.kind !== 'trigger' && s.kind !== 'end' && s.kind !== 'check');
  return (
    <ol className="x-bystep" aria-label={`${wf.name}: each step across the copies`}>
      {rows.map((s) => {
        const marks = pass.copies.map((c) => ({ c, r: c.steps.find((r) => r.key === `${wf.id}.${s.id}`) }));
        const started = marks.filter((m) => m.r?.status);
        return (
          <li key={s.id}>
            <span className="x-n">{s.name}</span>
            <span className="x-marks">
              {started.length
                ? started.map(({ c, r }) => {
                    const sw = r!.status === 'start' && run.state !== 'running' && run.state !== 'needs-you' ? BLOCK_STATE.stopped : stepWord(r!);
                    return (
                      <span key={c.id} className={`x-mark is-${sw.tone}`} title={`${c.label}${c.title ? ` ${c.title}` : ''}: ${sw.word}`}>
                        <Icon name={sw.icon} size={14} />
                        <span className="sr">{sw.word}: </span>
                        {c.label}
                      </span>
                    );
                  })
                : <span className="x-quiet">Not started</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
