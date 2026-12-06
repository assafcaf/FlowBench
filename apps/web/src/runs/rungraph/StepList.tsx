import { shownName } from '@flowbench/core';
/** The run's steps as rows (docs/runs-progress.md): a step's line, what opens under it, and a sub-workflow's own steps. */
import type { Slug, Workflow } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { Icon, TypeIcon } from '../../ui/Icon';
import { STEP } from '../../ui/types';
import type { RunView, StepRow } from '../api';
import { askTime, asksYou, blockLanes, blockStates, blockTime, blockWord, defaultPick, progressWord, pulseOf, stepTime, workflowOf, type BlockRun, type RowWithOutputs, type RunWithVersion } from '../graph';
import { BLOCK_STATE, stepWord } from '../words';
import { judgedBy, phasesOf, retryWord, type ProgressStep } from '../progress';
import { lanesOf, tallyWords, uncovered } from '../activity';
import { pastOf } from '../needsModel';
import { OUT_WORD, outputsOf } from '../outputs';
import { copySetOf } from '../copies';
import { Activity } from './Activity';
import { Copies } from './Copies';
import { useRunGraph } from './context';

/** A file of the step: a written one links; one still to come is a quiet ghost that says why, never a link to nothing. */
function Outputs({ rows, made }: { rows: RowWithOutputs[]; made?: boolean }) {
  const { onFile } = useRunGraph();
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
function StepDetail({ wf, ps, b, run, depth, plain }: { wf: Workflow; ps: ProgressStep; b: BlockRun; run: RunView; depth: number; plain?: boolean }) {
  const { doc, now } = useRunGraph();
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
      <Outputs rows={[own, ...items].filter((r): r is RowWithOutputs => !!r)} made={!!sub} />
      {lanes.length ? <Activity lanes={lanes} /> : null}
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
        <Copies wf={sub} set={copySetOf(run, key)!} run={run} depth={depth} />
      ) : sub && depth < 3 ? (
        <StepList wf={sub} run={run} depth={depth + 1} plain={plain} />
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
function StepLine({ wf, ps, states, run, depth, open, onToggle, pulse }: { wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunView; depth: number; open: boolean; onToggle: () => void; pulse: boolean }) {
  const { doc, now, onFile } = useRunGraph();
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
  const second = marks.length || retry || own?.gate || made.length || items.length > 1 || tally || b.state === 'stopped' || b.state === 'abandoned';
  return (
    <li className={`x-st is-${b.state}${open ? ' is-open' : ''}`} data-key={key}>
      <button type="button" className="x-row" aria-expanded={hasMore ? open : undefined} disabled={!hasMore} onClick={onToggle}>
        <span className={`x-g is-${sw.tone}${pulse && sw === w ? ' is-pulse' : ''}`} title={sw.word}>
          <Icon name={sw.icon} size={16} />
          <span className="sr">{sw.word}: </span>
        </span>
        <span className="x-n">{shownName(step)}</span>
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
              <span key={c.id} className={`x-mark is-${cw.tone}`} title={`${shownName(c)}: ${cw.word}`}>
                <Icon name={cw.icon} size={14} />
                <span className="sr">{cw.word}: </span>
                {shownName(c)}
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
          {b.state === 'stopped' || b.state === 'abandoned' ? <span className="x-stop">{w.word}</span> : null}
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
      {open && hasMore ? <StepDetail wf={wf} ps={ps} b={b} run={run} depth={depth} /> : null}
    </li>
  );
}

/** The steps of one workflow as rows (a sub-workflow's, inside its row): one open at a time, the one at work first. */
export function StepList({ wf, run, depth, picked, plain }: { wf: Workflow; run: RunView; depth: number; picked?: { id: Slug; n: number }; plain?: boolean }) {
  const { doc } = useRunGraph();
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
        <StepLine key={ps.step.id} wf={wf} ps={ps} states={states} run={run} depth={depth} open={(picked?.id ?? cur) === ps.step.id} pulse={pulse === ps.step.id} onToggle={() => setOpen((o) => ((o === undefined ? auto : o) === ps.step.id ? null : ps.step.id))} />
      ))}
    </ol>
  );
}

/** A sub-workflow phase: its loop and items, then its own steps as rows, with no second header. */
export function WorkflowPhase({ wf, ps, states, run }: { wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunWithVersion }) {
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
        <StepDetail wf={wf} ps={ps} b={b} run={run} depth={0} plain />
      </div>
    </>
  );
}

/** A top-level step: it opens by itself when it is the one at work, or when it was picked (graph, transcript). */
export function PhaseStep(p: { wf: Workflow; ps: ProgressStep; states: Map<Slug, BlockRun>; run: RunWithVersion; pulse: boolean; picked?: { id: Slug; n: number } }) {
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
