/**
 * The band on top of the run page (docs/runs-workspace.md): the run's own graph, as the workflow
 * draws it, with each block wearing its run state. It is the editor's canvas, read only: every
 * block shows (nothing folds away), and you pan, zoom and fit as you do there. A nested workflow
 * opens in place, with a path back ("Run › Build") and, when it runs once per item, every copy on
 * one clock (CopyLanes): a lane per copy, the one shown picked there. Its bottom edge drags the
 * graph taller or shorter (bandHeight.ts), as the Talk panel's left edge widens it. A click on a
 * block opens its panel over the graph, read only, as on the editor's canvas (RunInspector).
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useCallback, useMemo, useState } from 'react';
import type { RunMark } from '../canvas/mode';
import { Icon } from '../ui/Icon';
import { activityBadge, lanesOf } from './activity';
import { useBandHeight } from './bandHeight';
import { CopyLanes } from './CopyLanes';
import { badgeOf, blockWord, summaryParts } from './graph';
import { RunCanvas } from './RunCanvas';
import { RunInspector } from './RunInspector';
import { missingWord } from './outputs';
import { BLOCK_STATE } from './words';
import { laneTree, tileWork, type Level, type Scope } from './workspaceModel';

/** A tile's second line: a test count, the items or copies done, else who works there. */
function tileBadge(s: Scope, id: Slug): string | undefined {
  const b = s.states.get(id);
  if (!b || b.state === 'idle') return undefined;
  const own = `${s.wf.id}.${id}`;
  const lanes = lanesOf(s.run.lanes, own);
  const tally = [...lanes].reverse().find((l) => l.tally);
  if (b.state !== 'running' && b.state !== 'needs-you') {
    const missing = missingWord(b.rows);
    if (missing) return missing;
  }
  return (tally ? activityBadge([tally]) : undefined) ?? badgeOf(b) ?? tileWork(laneTree(s.run.lanes, own));
}

export interface BandProps {
  doc: WorkflowFile;
  scope: Scope;
  selected?: Slug | undefined;
  onPick: (id: Slug) => void;
  onPath: (path: Level[]) => void;
  now: number;
}

export function RunBand({ doc, scope: s, selected, onPick, onPath, now }: BandProps) {
  const marks = useMemo(
    () =>
      new Map<Slug, RunMark>(
        s.wf.steps.map((x) => {
          const b = s.states.get(x.id);
          const state = b?.state ?? 'idle';
          const w = BLOCK_STATE[state];
          const badge = b ? tileBadge(s, x.id) : undefined;
          return [x.id, { state, word: b ? blockWord(b).word : w.word, icon: w.icon, tone: w.tone, ...(badge ? { badge } : {}) }];
        }),
      ),
    [s],
  );
  const parts = summaryParts(s.wf, s.states, s.run);
  const nested = s.crumbs.length > 1;
  const c = s.copies;
  const size = useBandHeight();
  // A click on a block also opens its panel (what the block is, read only), as on the editor's canvas.
  const [inspect, setInspect] = useState<Slug | null>(null);
  const pick = useCallback(
    (id: Slug) => {
      setInspect(id);
      onPick(id);
    },
    [onPick],
  );
  const close = useCallback(() => setInspect(null), []);
  const levelKey = s.path.map((l) => `${l.block}${l.copy ? `:${l.copy}` : ''}`).join('/');
  return (
    <section className="fb-rband" aria-label="The run's graph" data-run-graph="">
      <div className="x-bar">
        <nav className="x-crumbs" aria-label="Where in the run">
          {nested
            ? s.crumbs.map((cr, i) =>
                i < s.crumbs.length - 1 ? (
                  <span key={i} className="x-cr">
                    <button type="button" className="fb-link" onClick={() => onPath(cr.path)}>
                      {cr.name}
                    </button>
                    <span className="x-sep" aria-hidden>›</span>
                  </span>
                ) : (
                  <span key={i} className="x-cr is-here" aria-current="location">
                    {cr.name}
                  </span>
                ),
              )
            : <span className="x-cr is-here">{s.wf.name}</span>}
        </nav>
        <ul className="x-sum" aria-label="Where the run is">
          {parts.map((p, i) => (
            <li key={i} className={`is-${p.state}`}>
              <Icon name={BLOCK_STATE[p.state].icon} size={14} /> {p.text}
            </li>
          ))}
        </ul>
      </div>
      {c && (c.all.length > 1 || c.set.passes.length > 1) ? (
        <CopyLanes set={c.set} run={s.run} now={now} current={c.copy.id} onOpen={(copy) => onPath([...s.path.slice(0, -1), { block: s.path.at(-1)!.block, copy }])} />
      ) : null}
      <div className="x-graph" ref={size.graphRef} style={size.height === undefined ? undefined : { height: size.height }}>
        <RunCanvas key={levelKey} doc={doc} workflow={s.wf.id} marks={marks} selected={selected} onPick={pick} refit={size.settled} label={`${s.wf.name}: its blocks and where the run is`} />
        {inspect ? <RunInspector doc={doc} wf={s.wf.id} id={inspect} onClose={close} /> : null}
      </div>
      <div
        className="x-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the run's graph"
        aria-valuemin={size.min}
        aria-valuemax={size.max}
        aria-valuenow={size.now}
        tabIndex={0}
        title="Drag to resize · double-click for the usual height"
        onPointerDown={size.startDrag}
        onKeyDown={size.onKey}
        onDoubleClick={size.reset}
      />
    </section>
  );
}
