/**
 * The run page's hero (docs/runs-progress.md): the run as a short plan, top to bottom, cut into
 * phases; each step a row with what happened, opening to what runs inside it. The workflow's graph
 * is one press away. When the run's version is no longer kept in this browser, the step list
 * takes its place. The rows themselves live in rungraph/ and read the run's version, the clock and
 * how a file opens from RunGraphContext.
 */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MiniGraph } from '../home/MiniGraph';
import { EmptyState } from '../ui';
import { Icon, TypeIcon } from '../ui/Icon';
import { useVersions, versionOf } from '../store/versions';
import { projectScope } from '../store/route';
import type { Lane, RunView, StepRow } from './api';
import { askTime, asksYou, badgeOf, blockLanes, blockOfKey, blockStates, blockTime, stepTime, blockWord, progressWord, pulseOf, workflowOf, type BlockRun, type BlockState, type RowWithOutputs, type RunWithVersion } from './graph';
import { BLOCK_STATE, stepWord, triesWord } from './words';
import { openPhases, phaseOfBlock, phasesOf, phaseShare, phaseState, type Phase } from './progress';
import { activityBadge, lanesOf } from './activity';
import { PICK_EVENT } from './Transcript';
import { pastOf } from './needsModel';
import { missingWord, outputsOf } from './outputs';
import { RunGraphContext } from './rungraph/context';
import { PhaseStep, WorkflowPhase } from './rungraph/StepList';
import { asRun } from '../store/names';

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

/** A phase's agents: of its steps and the checks that judge them. */
const phaseLanes = (doc: WorkflowFile, wf: Workflow, p: Phase, run: Pick<RunView, 'lanes'>): Lane[] =>
  p.steps.flatMap((s) => [s.step.id, ...s.checks.map((c) => c.id)]).flatMap((id) => blockLanes(doc, wf, id, run));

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
  // the versions kept here are the open project's: another project's vN is another workflow
  const kept = run.version !== undefined && run.project && run.project === projectScope() ? versionOf(versions, run.version) : undefined;
  // named as the run's plan named its blocks (ADR-0052), never by today's naming
  const doc = kept ? asRun(kept.doc, run.steps) : undefined;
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
        <p className="x-quiet x-note">This run's workflow can't be read here, so its steps show as a list.</p>
        <Steps steps={run.steps} now={now} />
      </div>
    );
  }
  const many = phases.length > 1;
  const isOpen = (p: Phase) => !many || (toggled.get(p.id) ?? auto.has(p.id));
  const pulse = pulseOf(wf, states, run);
  return (
    <div className="fb-rgraph fb-rprog" data-run-graph="" ref={box}>
      {many ? (
        <Strip
          phases={phases}
          states={states}
          asks={(p) => {
            const a = phaseState(p, states) === 'running' ? askTime(run, phaseLanes(doc, wf, p, run), now) : undefined;
            return asksYou(a);
          }}
        />
      ) : null}
      <RunGraphContext.Provider value={{ doc, now, onFile }}>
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
                    <WorkflowPhase wf={wf} ps={p.steps[0]!} states={states} run={run} />
                  </div>
                ) : open ? (
                  <ol className="fb-rlist">
                    {p.steps.map((ps) => (
                      <PhaseStep key={ps.step.id} wf={wf} ps={ps} states={states} run={run} pulse={pulse === ps.step.id} picked={picked} />
                    ))}
                  </ol>
                ) : null}
              </li>
            );
          })}
        </ol>
      </RunGraphContext.Provider>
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
