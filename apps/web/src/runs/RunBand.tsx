/**
 * The band on top of the run page (docs/runs-workspace.md): the run's own graph, as the workflow
 * draws it, with each block wearing its run state and who works in it. A nested workflow opens in
 * place, with a path back ("Run › Build") and, when it runs once per item, a pick of the copy.
 * Steps that have not started fold into one "later steps" group, except the next ones.
 */
import type { Slug } from '@flowbench/schema';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { MiniGraph } from '../home/MiniGraph';
import { Icon } from '../ui/Icon';
import { activityBadge, lanesOf } from './activity';
import { copyState } from './copies';
import { badgeOf, blockWord, pulseOf, summaryParts } from './graph';
import { missingWord } from './outputs';
import { BLOCK_STATE } from './words';
import { foldLater, laneTree, tileWork, type Level, type Scope } from './workspaceModel';

/** The container's width, for an SVG drawn in screen units. */
export function useWidth(fallback: number): [RefObject<HTMLDivElement | null>, number] {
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
  scope: Scope;
  selected?: Slug | undefined;
  onPick: (id: Slug) => void;
  onPath: (path: Level[]) => void;
}

export function RunBand({ scope: s, selected, onPick, onPath }: BandProps) {
  const [ref, width] = useWidth(1100);
  // A manual unfold stays open for this level until the page closes.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const levelKey = s.path.map((l) => l.block).join('/');
  const fold = foldLater(s.wf, s.states, open.has(levelKey));
  const states = new Map(
    s.wf.steps.flatMap((x) => {
      const b = s.states.get(x.id);
      if (!b) return [];
      const badge = tileBadge(s, x.id);
      return [[x.id, { state: b.state, word: blockWord(b).word, ...(badge ? { badge } : {}) }] as const];
    }),
  );
  const parts = summaryParts(s.wf, s.states, s.run);
  const pulse = pulseOf(s.wf, s.states, s.run);
  const nested = s.crumbs.length > 1;
  const c = s.copies;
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
        {open.has(levelKey) ? (
          <button type="button" className="fb-link x-refold" onClick={() => setOpen((o) => new Set([...o].filter((k) => k !== levelKey)))}>
            Fold later steps
          </button>
        ) : null}
      </div>
      <div className="x-graph" ref={ref}>
        <MiniGraph
          workflow={s.wf}
          width={width}
          height={width < 600 ? 120 : Math.max(150, Math.min(210, width / 6))}
          node={30}
          maxScale={0.8}
          labels
          states={states}
          {...(selected ? { selected } : {})}
          onPick={onPick}
          pulse={pulse ?? null}
          label={`${s.wf.name}: its blocks and where the run is`}
          {...(fold ? { fold: { ...fold, onOpen: () => setOpen((o) => new Set(o).add(levelKey)) } } : {})}
        />
      </div>
    </section>
  );
}
