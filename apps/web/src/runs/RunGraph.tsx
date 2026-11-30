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
import { activityBadge, foldProofs, laneCounts, lanesOf, laneSays, laneTime, proofName, tallyWords, uncovered } from './activity';
import type { Lane, Tally } from './api';
import { TypeIcon } from '../ui/Icon';
import { PICK_EVENT, showVoice } from './Transcript';
import { missingWord, OUT_WORD, outputsOf } from './outputs';

/** The step's time: "running 3 min" while it runs ("waiting" while it needs you), else how long it took. */
export function stepTime(s: StepRow, now: number): string {
  if (!s.startedAt) return '';
  if (s.stopped) return s.endedAt ? `ran ${between(s.startedAt, s.endedAt, now)}` : '';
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

/** One block's facts: glyph + word, time and tries, the gate's decision, its files, its items, its nested graph. */
function BlockDetail({ doc, wf, id, states, run, now, onFile, depth = 0 }: { doc: WorkflowFile; wf: Workflow; id: Slug; states: Map<Slug, BlockRun>; run: RunView; now: number; onFile: (p: string) => void; depth?: number }) {
  const step = wf.steps.find((s) => s.id === id);
  const b = states.get(id);
  const own = b?.rows.find((r) => r.key === `${wf.id}.${id}`);
  const items = b?.rows.filter((r) => r.kind === 'item' && r.key.startsWith(`${wf.id}.${id}.`)) ?? [];
  const lanes = step?.kind === 'workflow' ? [] : lanesOf(run.lanes, `${wf.id}.${id}`);
  const rest = uncovered(items, lanes);
  const outputs = outputsOf([own, ...items].filter((r): r is RowWithOutputs => !!r));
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
          {outputs.map((o) =>
            o.state === 'made' ? (
              <li key={o.path}>
                <button type="button" className="fb-link x-file" onClick={() => onFile(o.path)} title={o.path}>
                  <Icon name="file" size={14} /> {o.path.split('/').pop()}
                </button>
              </li>
            ) : (
              // Promised by the workflow, not written yet: a ghost, never a link to nothing.
              <li key={o.path} className={`x-ghost is-${o.state}`} title={`${o.path}: ${OUT_WORD[o.state]}`}>
                <Icon name={o.state === 'missing' ? 'warn' : 'file'} size={14} /> <span className="x-fn">{o.path.split('/').pop()}</span>
                {' '}
                <span className="x-fw">{OUT_WORD[o.state]}</span>
              </li>
            ),
          )}
        </ul>
      ) : null}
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
      {sub && subStates && depth < 2 ? (
        <div className="x-sub" ref={ref}>
          <MiniGraph workflow={sub} width={width} height={116} labels states={tileStates(sub, subStates, run)} selected={innerPick} onPick={setInner} pulse={null} label={`${sub.name}: its blocks and their state`} />
          {innerPick ? <BlockDetail key={innerPick} doc={doc} wf={sub} id={innerPick} states={subStates} run={run} now={now} onFile={onFile} depth={depth + 1} /> : null}
        </div>
      ) : null}
      {!depth && !b.rows.length && step.kind !== 'trigger' ? <p className="x-quiet">Not started yet.</p> : null}
    </section>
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

export function RunGraph({ run, now, onFile }: { run: RunWithVersion; now: number; onFile: (path: string) => void }) {
  const versions = useVersions();
  const kept = run.version !== undefined ? versionOf(versions, run.version) : undefined;
  const doc = kept?.doc;
  const wf = doc ? workflowOf(doc, run.workflowId ?? doc.root) : undefined;
  const states = useMemo(() => (doc && wf ? blockStates(doc, wf.id, run) : undefined), [doc, wf, run]);
  const [picked, setPicked] = useState<Slug | undefined>();
  const [row, setRow] = useState<string | undefined>();
  const [ref, width] = useWidth(816);
  const box = useRef<HTMLDivElement | null>(null);
  // A step's header in the transcript asks for its block here.
  useEffect(() => {
    const on = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      const id = states ? blockOfKey(states).get(key) : undefined;
      if (!id) return;
      setPicked(id);
      setRow(key);
      box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    window.addEventListener(PICK_EVENT, on);
    return () => window.removeEventListener(PICK_EVENT, on);
  }, [states]);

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
    <div className="fb-rgraph" data-run-graph="" ref={box}>
      <div className="x-hero" ref={ref}>
        <MiniGraph workflow={wf} width={width} height={200} node={30} labels states={tileStates(wf, states, run)} selected={sel} onPick={(id) => {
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
