/**
 * The run page's hero (design-2 §3): the workflow the run started from, drawn as the project home
 * draws it, each block wearing its run state; one summary line under it; then the selected
 * block's facts. Below 600 px, and when the run's version is no longer kept in this browser, the
 * step list takes the graph's place (one form per width).
 */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MiniGraph } from '../home/MiniGraph';
import { EmptyState } from '../ui';
import { Icon } from '../ui/Icon';
import { STEP } from '../ui/types';
import { useVersions, versionOf } from '../store/versions';
import type { RunView, StepRow } from './api';
import { badgeOf, blockOfKey, blockStates, blockWord, defaultPick, progressWord, pulseOf, summaryParts, workflowOf, type BlockRun, type RowWithOutputs, type RunWithVersion } from './graph';
import { BLOCK_STATE, between, stepWord, triesWord } from './words';

/** The step's time: "running 3 min" while it runs ("waiting" while it needs you), else how long it took. */
export function stepTime(s: StepRow, now: number): string {
  if (!s.startedAt) return '';
  if (s.waiting && !s.endedAt) return `waiting ${between(s.startedAt, undefined, now)}`;
  if (s.status === 'start') return `running ${between(s.startedAt, undefined, now)}`;
  return s.endedAt ? between(s.startedAt, s.endedAt, now) : '';
}

/** A block's time: from its first start to its last end, or "running 3 min" while it goes on. */
export function blockTime(b: BlockRun, now: number): string {
  const starts = b.rows.filter((r) => r.startedAt).map((r) => Date.parse(r.startedAt!));
  if (!starts.length) return '';
  const from = new Date(Math.min(...starts)).toISOString();
  if (b.state === 'needs-you') return `waiting ${between(b.rows.find((r) => r.waiting)?.startedAt ?? from, undefined, now)}`;
  if (b.state === 'running') return `running ${between(from, undefined, now)}`;
  const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
  return ends.length ? between(from, Math.max(...ends), now) : '';
}

/** The step list (narrow screens, versions no longer kept): rows open their block when they can. */
export function Steps({ steps, now, onPick, picked }: { steps: StepRow[]; now: number; onPick?: (key: string) => void; picked?: (key: string) => boolean }) {
  if (!steps.length) return <EmptyState inline icon="idle">No steps have started yet.</EmptyState>;
  // The run's one pulse: the first running row.
  const pulse = steps.find((s) => s.status === 'start' && !s.waiting)?.key;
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

const tileStates = (wf: Workflow, states: Map<Slug, BlockRun>) =>
  new Map(
    wf.steps.flatMap((s) => {
      const b = states.get(s.id);
      if (!b) return [];
      const badge = badgeOf(b);
      return [[s.id, { state: b.state, word: blockWord(b).word, ...(badge ? { badge } : {}) }] as const];
    }),
  );

/** One block's facts: glyph + word, time and tries, the gate's decision, its files, its items, its nested graph. */
function BlockDetail({ doc, wf, id, states, run, now, onFile, depth = 0 }: { doc: WorkflowFile; wf: Workflow; id: Slug; states: Map<Slug, BlockRun>; run: RunView; now: number; onFile: (p: string) => void; depth?: number }) {
  const step = wf.steps.find((s) => s.id === id);
  const b = states.get(id);
  const own = b?.rows.find((r) => r.key === `${wf.id}.${id}`);
  const items = b?.rows.filter((r) => r.kind === 'item' && r.key.startsWith(`${wf.id}.${id}.`)) ?? [];
  const outputs = [...new Set([own, ...items].flatMap((r) => (r as RowWithOutputs | undefined)?.outputs ?? []))];
  const sub = step?.kind === 'workflow' ? workflowOf(doc, step.workflow) : undefined;
  const subStates = useMemo(() => (sub ? blockStates(doc, sub.id, run) : undefined), [doc, sub, run]);
  const [inner, setInner] = useState<Slug | undefined>();
  const [ref, width] = useWidth(600);
  if (!step || !b) return null;
  const w = blockWord(b);
  const tries = b.rows.find((r) => r.tries)?.tries;
  const gate = own?.gate;
  const time = blockTime(b, now);
  const innerPick = sub && subStates ? (inner ?? defaultPick(sub, subStates, run)) : undefined;
  return (
    <section className={`fb-rblock${depth ? ' is-nested' : ''}`} aria-label={`${step.name} · ${w.word}`}>
      <header className="x-head">
        <span className={`x-g is-${w.tone}`} aria-hidden>
          <Icon name={w.icon} size={14} />
        </span>
        <span className="x-w">{w.word}</span>
        <h3 className="x-n">{step.name}</h3>
        <span className="x-k">{STEP[step.kind].word}</span>
        <span className="x-facts">
          {b.progress ? <span>{progressWord(b.progress)}</span> : null}
          {tries ? <span>{triesWord(tries)}</span> : null}
          {time ? <span>{time}</span> : null}
        </span>
      </header>
      {gate ? (
        <p className="x-gate">
          <span className="x-l">Decision</span> {gate.decision}
          {gate.comment ? <span className="x-c"> · ‘{gate.comment}’</span> : null}
        </p>
      ) : null}
      {outputs.length ? (
        <ul className="x-outs" aria-label="Output files">
          {outputs.map((p) => (
            <li key={p}>
              <button type="button" className="fb-link x-file" onClick={() => onFile(p)} title={p}>
                <Icon name="file" size={14} /> {p.split('/').pop()}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {items.length ? (
        <ol className="x-items" aria-label="Items">
          {items.map((r) => {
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
      {sub && subStates && depth < 2 ? (
        <div className="x-sub" ref={ref}>
          <MiniGraph workflow={sub} width={width} height={116} labels states={tileStates(sub, subStates)} selected={innerPick} onPick={setInner} pulse={null} label={`${sub.name}: its blocks and their state`} />
          {innerPick ? <BlockDetail key={innerPick} doc={doc} wf={sub} id={innerPick} states={subStates} run={run} now={now} onFile={onFile} depth={depth + 1} /> : null}
        </div>
      ) : null}
      {!depth && !b.rows.length && step.kind !== 'trigger' ? <p className="x-quiet">Not started yet.</p> : null}
    </section>
  );
}

export function RunGraph({ run, now, onFile }: { run: RunWithVersion; now: number; onFile: (path: string) => void }) {
  const versions = useVersions();
  const kept = run.version !== undefined ? versionOf(versions, run.version) : undefined;
  const doc = kept?.doc;
  const wf = doc ? workflowOf(doc, run.workflowId ?? doc.root) : undefined;
  const states = useMemo(() => (doc && wf ? blockStates(doc, wf.id, run) : undefined), [doc, wf, run]);
  const [picked, setPicked] = useState<Slug | undefined>();
  const [row, setRow] = useState<string | undefined>();
  const [ref, width] = useWidth(816);

  if (!doc || !wf || !states) {
    return (
      <div className="fb-rgraph is-list">
        {run.version !== undefined ? <p className="x-quiet x-note">{`v${run.version} is no longer kept here, so its steps show as a list.`}</p> : null}
        <Steps steps={run.steps} now={now} />
      </div>
    );
  }
  const sel = picked && states.has(picked) ? picked : defaultPick(wf, states, run);
  const parts = summaryParts(wf, states, run);
  const keys = blockOfKey(states);
  return (
    <div className="fb-rgraph" data-run-graph="">
      <div className="x-hero" ref={ref}>
        <MiniGraph workflow={wf} width={width} height={200} node={30} labels states={tileStates(wf, states)} selected={sel} onPick={(id) => {
            setPicked(id);
            setRow(undefined);
          }} pulse={pulseOf(wf, states, run) ?? null} label={`${wf.name}: its blocks and where the run is`} />
      </div>
      <p className="x-sum">
        {parts.map((p, i) => {
          const w = BLOCK_STATE[p.state];
          return (
            <span key={p.state} className={`x-part is-${w.tone}`}>
              {i ? <span className="x-dot" aria-hidden>·</span> : null}
              <Icon name={w.icon} size={14} className="x-g" />
              {p.text}
            </span>
          );
        })}
      </p>
      <div className="x-list">
        <Steps
          steps={run.steps}
          now={now}
          onPick={(k) => {
            const id = keys.get(k);
            if (!id) return;
            setPicked(id);
            setRow(k);
          }}
          picked={(k) => k === row && keys.get(k) === sel}
        />
      </div>
      {sel ? <BlockDetail key={sel} doc={doc} wf={wf} id={sel} states={states} run={run} now={now} onFile={onFile} /> : null}
    </div>
  );
}
