import { shownName } from '@flowbench/core';
/** A block that runs a nested workflow once per item (docs/runs-copies.md). */
import type { Workflow } from '@flowbench/schema';
import { useMemo, useState } from 'react';
import { Icon } from '../../ui/Icon';
import type { CopyPass, CopyRow, CopySet, RunView } from '../api';
import { stepTime, type BlockState } from '../graph';
import { BLOCK_STATE, stepWord } from '../words';
import { copiesWord, copyAt, copyRun, copyState, lastPass, runnerOf, stripRows } from '../copies';
import { showVoice } from '../Transcript';
import { StepList } from './StepList';
import { useRunGraph } from './context';

/**
 * A block that runs a nested workflow once per item (docs/runs-copies.md): one row per copy, named
 * by its item, with a strip of its steps and where it is; opening a copy shows its own steps, the
 * same rows as anywhere else. "By step" is the other lens: each step with every copy's mark.
 * Earlier passes (a loop ran the block again) fold under the latest.
 */
export function Copies({ wf, set, run, depth }: { wf: Workflow; set: CopySet; run: RunView; depth: number }) {
  const [by, setBy] = useState<'item' | 'step'>('item');
  const last = lastPass(set);
  const earlier = set.passes.slice(0, -1).reverse();
  const n = last.copies.length;
  return (
    <div className="fb-copies" data-copies={set.key}>
      <div className="x-cbar">
        <span className="x-cw">
          {set.passes.length > 1 ? `Round ${last.n} · ` : ''}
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
      {by === 'item' ? <CopyList wf={wf} set={set} pass={last} run={run} depth={depth} /> : <ByStep wf={wf} pass={last} run={run} />}
      {earlier.length ? (
        <details className="x-earlier">
          <summary>
            {earlier.length === 1 ? 'An earlier round' : `${earlier.length} earlier rounds`} · {plural(earlier.reduce((k, p) => k + p.copies.length, 0), 'copy', 'copies')}
          </summary>
          {earlier.map((p) => (
            <div key={p.n} className="x-pass">
              <div className="x-cw">
                Round {p.n} · {copiesWord(p)}
              </div>
              <CopyList wf={wf} set={set} pass={p} run={run} depth={depth} past />
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function CopyList({ wf, set, pass, run, depth, past }: { wf: Workflow; set: CopySet; pass: CopyPass; run: RunView; depth: number; past?: boolean }) {
  // One copy opens by itself: the one that needs you, else the only one.
  const st = pass.copies.map((c) => (past ? (c.status === 'done' ? 'done' : 'stopped') : copyState(c, run)));
  const auto = pass.copies.length === 1 ? pass.copies[0]!.id : pass.copies[st.findIndex((x) => x === 'needs-you')]?.id;
  const [open, setOpen] = useState<string | null | undefined>();
  const cur = open === undefined ? auto : open;
  return (
    <ol className="x-copies" aria-label={`${wf.name}: one copy per item`}>
      {pass.copies.map((c, i) => (
        <CopyLine key={c.id} wf={wf} set={set} c={c} state={st[i]!} run={run} depth={depth} open={cur === c.id} onToggle={() => setOpen(cur === c.id ? null : c.id)} />
      ))}
    </ol>
  );
}

function CopyLine({ wf, set, c, state, run, depth, open, onToggle }: { wf: Workflow; set: CopySet; c: CopyRow; state: BlockState; run: RunView; depth: number; open: boolean; onToggle: () => void }) {
  const { now } = useRunGraph();
  const w = BLOCK_STATE[state];
  const at = copyAt(c);
  const strip = stripRows(c);
  const time = stepTime({ key: c.id, name: c.label, kind: 'copy', depth: 0, ...(c.status ? { status: c.status } : {}), ...(c.startedAt ? { startedAt: c.startedAt } : {}), ...(c.endedAt ? { endedAt: c.endedAt } : {}), ...(state === 'stopped' || state === 'abandoned' ? { stopped: true as const } : {}) }, now);
  const where = state === 'done' ? '' : at ? at.name : '';
  const runner = runnerOf(run.lanes, set, c);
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
          <StepList wf={wf} run={inner} depth={depth + 1} plain />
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
            <span className="x-n">{shownName(s)}</span>
            <span className="x-marks">
              {started.length
                ? started.map(({ c, r }) => {
                    const sw = run.state === 'abandoned' && (r!.status === 'start' || r!.status === 'blocked') ? BLOCK_STATE.abandoned : r!.status === 'start' && run.state !== 'running' && run.state !== 'needs-you' ? BLOCK_STATE.stopped : stepWord(r!);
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
