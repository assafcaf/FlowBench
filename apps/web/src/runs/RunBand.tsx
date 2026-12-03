/**
 * The band on top of the run page (docs/runs-workspace.md): the run's own graph, as the workflow
 * draws it, with each block wearing its run state. It is the editor's canvas, read only: every
 * block shows (nothing folds away), and you pan, zoom and fit as you do there. A nested workflow
 * opens in place, with a path back ("Run › Build") and, when it runs once per item, a pick of the
 * copy.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useMemo } from 'react';
import type { RunMark } from '../canvas/mode';
import { Icon } from '../ui/Icon';
import { activityBadge, lanesOf } from './activity';
import { copyState } from './copies';
import { badgeOf, blockWord, summaryParts } from './graph';
import { RunCanvas } from './RunCanvas';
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
}

export function RunBand({ doc, scope: s, selected, onPick, onPath }: BandProps) {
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
        {c ? (
          <label className="x-copy">
            <span className="sr">Copy</span>
            <select
              value={c.copy.id}
              onChange={(e) => onPath([...s.path.slice(0, -1), { block: s.path.at(-1)!.block, copy: e.target.value }])}
            >
              {c.all.map((x, i) => (
                <option key={x.id} value={x.id}>
                  {`Copy ${i + 1} of ${c.all.length} · ${x.title ? `${x.label} ${x.title}` : x.label} · ${BLOCK_STATE[copyState(x, s.run)].word}`}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <ul className="x-sum" aria-label="Where the run is">
          {parts.map((p, i) => (
            <li key={i} className={`is-${p.state}`}>
              <Icon name={BLOCK_STATE[p.state].icon} size={14} /> {p.text}
            </li>
          ))}
          {c ? <li className="x-copies">{`copies: ${[...new Set(c.all.map((x) => BLOCK_STATE[copyState(x, s.run)].word.toLowerCase()))].map((w) => `${c.all.filter((x) => BLOCK_STATE[copyState(x, s.run)].word.toLowerCase() === w).length} ${w}`).join(', ')}`}</li> : null}
        </ul>
      </div>
      <div className="x-graph">
        <RunCanvas key={levelKey} doc={doc} workflow={s.wf.id} marks={marks} selected={selected} onPick={onPick} label={`${s.wf.name}: its blocks and where the run is`} />
      </div>
    </section>
  );
}
