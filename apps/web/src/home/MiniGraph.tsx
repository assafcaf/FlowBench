/**
 * A workflow as a small picture (home cards, version diffs): one tile per block (its kind glyph in
 * the kind's hue) and its waking connections, placed like the canvas places them (the saved
 * layout) or, without one, in simple columns along the connections. Drawn in screen units so the
 * tiles stay readable at any size. Read-only; the card around it is the link.
 *
 * With `states` (a run's page, design-2 §3) each tile also wears its run state three ways: a glyph
 * badge on its corner, the state's tile style, and the word in its title and aria-label. With
 * `onPick` the tiles are buttons (click, Enter, Space).
 */
import type { Connection, Slug, Step, Workflow } from '@flowbench/schema';
import { useMemo, type KeyboardEvent } from 'react';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { STEP } from '../ui/types';
import type { Mark } from '../versions/diff';

const CARD_W = 176;
const CARD_H = 96;
const NODE_DEFAULT = 22;

/** Columns along waking connections (loops and messages never start a step). */
function layered(wf: Workflow): Map<Slug, { x: number; y: number }> {
  const ids = wf.steps.map((s) => s.id);
  const rank = new Map<Slug, number>(ids.map((id) => [id, 0]));
  const edges = wf.connections.filter((c) => c.kind !== 'loop' && c.kind !== 'message' && rank.has(c.from.step) && rank.has(c.to.step) && c.from.step !== c.to.step);
  // Longest path, bounded by the number of steps (a cycle cannot run away).
  for (let i = 0; i < ids.length; i++) {
    let moved = false;
    for (const e of edges) {
      const r = rank.get(e.from.step)! + 1;
      if (r > rank.get(e.to.step)! && r < ids.length) {
        rank.set(e.to.step, r);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const rows = new Map<number, number>();
  const out = new Map<Slug, { x: number; y: number }>();
  for (const id of ids) {
    const r = rank.get(id)!;
    const row = rows.get(r) ?? 0;
    rows.set(r, row + 1);
    out.set(id, { x: r * (CARD_W + 64), y: row * (CARD_H + 36) });
  }
  return out;
}

/** Centres of the blocks in world units: the saved layout when it places every block. */
export function placeSteps(wf: Workflow): Map<Slug, { x: number; y: number }> {
  const pos = wf.layout?.positions ?? {};
  const saved = wf.steps.length > 0 && wf.steps.every((s) => pos[s.id]);
  const at = saved ? new Map(wf.steps.map((s) => [s.id, pos[s.id]!])) : layered(wf);
  return new Map([...at].map(([id, p]) => [id, { x: p.x + CARD_W / 2, y: p.y + CARD_H / 2 }]));
}

const STROKE: Record<Connection['kind'], { dash?: string; width: number }> = {
  handoff: { width: 1.25 },
  dispatch: { width: 2.25 },
  message: { dash: '1.5 3', width: 1.25 },
  after: { dash: '1 2.5', width: 1 },
  loop: { dash: '4 3', width: 1.25 },
};

export interface MiniGraphProps {
  workflow: Workflow;
  width?: number;
  height?: number;
  /** Per block / per connection: how it changed (version diffs). */
  marks?: { steps: Map<Slug, Mark>; wires: Map<Slug, Mark> };
  /** Show block names under the tiles when there is room. */
  labels?: boolean;
  /** What the picture says, for a screen reader (default: n blocks). */
  label?: string;
  /** Per block: its run state, the state's word, and a count under the name ("2 of 4"). */
  states?: Map<Slug, { state: RunTileState; word: string; badge?: string }>;
  /** The selected block (a ring around it). */
  selected?: Slug;
  /** Makes the tiles buttons. */
  onPick?: (id: Slug) => void;
  /** The one block that pulses (default: the first running one in `states` order; null: none). */
  pulse?: Slug | null;
  /** Tile size in px (default 22). */
  node?: number;
  /** The largest scale from world units (default 0.5: a thumbnail). */
  maxScale?: number;
  /** Blocks drawn as one group (a run's later steps): one quiet pill over where they sit, named by
   *  `label`; wires into the group end at its edge. With `onOpen` the pill is a button. */
  fold?: { hidden: Set<Slug>; label: string; onOpen?: () => void };
}

/** The run states a tile can wear (the same words as the run's BlockState). */
export type RunTileState = 'idle' | 'running' | 'needs-you' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skipped' | 'stopped';
const RUN_GLYPH: Record<RunTileState, IconName | undefined> = {
  idle: undefined,
  running: 'running',
  'needs-you': 'message',
  done: 'check',
  failed: 'error',
  rejected: 'error',
  blocked: 'blocked',
  skipped: 'idle',
  stopped: 'stop',
};

export function MiniGraph({ workflow, width = 360, height = 120, marks, labels, label, states, selected, onPick, pulse, node, fold, maxScale = 0.5 }: MiniGraphProps) {
  const NODE = node ?? NODE_DEFAULT;
  const counts = !!states && [...states.values()].some((v) => v.badge);
  const g = useMemo(() => {
    const at = placeSteps(workflow);
    const pts = [...at.values()];
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const padX = NODE + (labels ? 30 : 4);
    const padY = NODE / 2 + (labels ? 18 : 6) + (labels && counts ? 14 : 0) + (states ? 6 : 0);
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const s = Math.min((width - padX * 2) / bw, (height - padY * 2) / bh, maxScale);
    const ox = (width - bw * s) / 2;
    const oy = (height - bh * s) / 2;
    const map = new Map([...at].map(([id, p]) => [id, { x: ox + (p.x - minX) * s, y: oy + (p.y - minY) * s }]));
    // Room for names: tiles further apart than a short word.
    const xs = [...map].filter(([id]) => !fold?.hidden.has(id)).map(([, p]) => p.x).sort((a, b) => a - b);
    const gap = xs.slice(1).reduce((m, x, i) => Math.min(m, x - xs[i]! || Infinity), Infinity);
    // A name gets the room to the next column (about 6.5 px a character at 11 px).
    const chars = Math.floor((Math.min(gap, 140) - 8) / 6.5);
    return { map, names: !!labels && chars >= 10, chars };
  }, [workflow, width, height, labels, NODE, counts, states, maxScale, fold]);

  if (!workflow.steps.length) return null;
  const hidden = fold?.hidden;
  const group = (() => {
    const pts = hidden ? [...hidden].map((id) => g.map.get(id)).filter((p): p is { x: number; y: number } => !!p) : [];
    if (!pts.length) return undefined;
    const half = (node ?? NODE_DEFAULT) / 2;
    const x1 = Math.min(...pts.map((p) => p.x)) - half;
    const x2 = Math.max(x1 + 150, Math.max(...pts.map((p) => p.x)) + half);
    const y = pts.reduce((m, p) => m + p.y, 0) / pts.length;
    return { x1, x2: Math.min(x2, width - 4), y };
  })();
  const at = (id: Slug) => (hidden?.has(id) && group ? undefined : g.map.get(id));
  const stepOf = new Map<Slug, Step>(workflow.steps.map((s) => [s.id, s]));
  const half = NODE / 2;
  const pulsing = pulse === null ? undefined : (pulse ?? (states ? [...states].find(([, v]) => v.state === 'running')?.[0] : undefined));

  return (
    <svg className={`fb-mini${states ? ' is-run' : ''}`} viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role={onPick ? 'group' : 'img'} aria-label={label ?? `${workflow.steps.length} blocks`} preserveAspectRatio="xMidYMid meet">
      {workflow.connections.map((c, i) => {
        if (group && hidden?.has(c.from.step) && hidden.has(c.to.step)) return null;
        const into = group && hidden?.has(c.to.step) && !hidden.has(c.from.step);
        // Wires into the later steps end at the group's edge, once per source.
        if (into && workflow.connections.findIndex((x) => x.from.step === c.from.step && hidden!.has(x.to.step) && !hidden!.has(x.from.step)) !== i) return null;
        const a = at(c.from.step) ?? (group && hidden?.has(c.from.step) ? { x: group.x1 + NODE / 2, y: group.y } : undefined);
        const b = at(c.to.step) ?? (into && group ? { x: group.x1 + NODE / 2, y: group.y } : undefined);
        if (!a || !b) return null;
        const m = marks?.wires.get(c.id);
        const st = STROKE[c.kind] ?? STROKE.handoff;
        const cls = `x-w${m && m !== 'same' ? ` is-${m}` : ''}${marks && m === 'same' ? ' is-quiet' : ''}`;
        let d: string;
        if (c.kind === 'loop' || b.x <= a.x) {
          // Going back: an arc over the row.
          const lift = 18 + Math.abs(a.x - b.x) * 0.12;
          const top = Math.min(a.y, b.y) - half - lift;
          d = `M${a.x},${a.y - half} C${a.x},${top} ${b.x},${top} ${b.x},${b.y - half}`;
        } else {
          const x1 = a.x + half;
          const x2 = b.x - half;
          const mx = (x1 + x2) / 2;
          d = `M${x1},${a.y} C${mx},${a.y} ${mx},${b.y} ${x2},${b.y}`;
        }
        return <path key={c.id} className={cls} d={d} strokeWidth={st.width} strokeDasharray={st.dash} fill="none" />;
      })}
      {group && fold ? (
        <g
          className="x-fold"
          {...(fold.onOpen
            ? {
                role: 'button',
                tabIndex: 0,
                'aria-label': `${fold.label}: show them`,
                onClick: fold.onOpen,
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fold.onOpen!();
                  }
                },
              }
            : {})}
        >
          <title>{fold.label}</title>
          <rect x={group.x1} y={group.y - half} width={group.x2 - group.x1} height={NODE} rx={NODE / 2} />
          <text className="x-fl" x={(group.x1 + group.x2) / 2} y={group.y + 4} textAnchor="middle">
            {fold.label}
          </text>
        </g>
      ) : null}
      {[...g.map].filter(([id]) => !group || !hidden?.has(id)).map(([id, p]) => {
        const s = stepOf.get(id)!;
        const meta = STEP[s.kind];
        const m = marks?.steps.get(id);
        const run = states?.get(id);
        const glyph = run ? RUN_GLYPH[run.state] : undefined;
        const cls = `x-n${m && m !== 'same' ? ` is-${m}` : ''}${marks && m === 'same' ? ' is-quiet' : ''}${run ? ` is-run-${run.state}` : ''}${id === selected ? ' is-sel' : ''}${id === pulsing ? ' is-pulse' : ''}`;
        const said = `${meta.word} · ${s.name}${m && m !== 'same' ? ` · ${m}` : ''}${run ? ` · ${run.word}${run.badge ? ` · ${run.badge}` : ''}` : ''}`;
        const rx = s.kind === 'trigger' || s.kind === 'end' ? NODE / 2 : 5;
        const pick = onPick
          ? {
              role: 'button',
              tabIndex: 0,
              'aria-label': said,
              'aria-pressed': id === selected,
              onClick: () => onPick(id),
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onPick(id);
                }
              },
            }
          : {};
        return (
          <g key={id} className={cls} transform={`translate(${p.x - half},${p.y - half})`} {...pick}>
            <title>{said}</title>
            {id === selected ? <rect className="x-sel" x={-4} y={-4} width={NODE + 8} height={NODE + 8} rx={rx + 4} /> : null}
            {run?.state === 'needs-you' ? <rect className="x-ring" x={-3} y={-3} width={NODE + 6} height={NODE + 6} rx={rx + 3} /> : null}
            <rect width={NODE} height={NODE} rx={rx} />
            <foreignObject width={NODE} height={NODE}>
              <span className="x-ic">
                <TypeIcon kind={{ step: s.kind }} size={NODE >= 30 ? 16 : 12} />
              </span>
            </foreignObject>
            {glyph ? (
              <g className="x-badge" transform={`translate(${NODE - 4},${-6})`} aria-hidden>
                <circle cx={5} cy={5} r={7} />
                <foreignObject x={-2} y={-2} width={14} height={14}>
                  <span className="x-bg">
                    <Icon name={glyph} size={10} />
                  </span>
                </foreignObject>
              </g>
            ) : null}
            {g.names ? (
              <text className="x-l" x={half} y={NODE + (states ? 16 : 12)} textAnchor="middle">
                {s.name.length > g.chars ? `${s.name.slice(0, g.chars - 1)}…` : s.name}
              </text>
            ) : null}
            {g.names && run?.badge ? (
              <text className="x-c" x={half} y={NODE + 29} textAnchor="middle">
                {run.badge}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
