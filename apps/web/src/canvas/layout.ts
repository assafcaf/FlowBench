/** Tidy up (round 4): one left-to-right row over the waking connections. Branches stack
 *  in their column, each column left-aligned; nothing wraps, so no wire runs back across the canvas
 *  except a loop (left out of the ranking, with messages: neither starts a step). An order-only
 *  After wire never adds a column: when its target already waits on a waking wire, the After is
 *  left out and the two blocks share a column (Summarize under Approve change). A long flow is a
 *  pan, not a second row. Card geometry lives here so the card (BlockNode) and the estimates
 *  agree: a card is as wide as its name (CARD_MIN..CARD_MAX); Trigger and End are small pills. */
import type { Connection, Slug, Step, Workflow } from '@flowbench/schema';
import { CHECK_FAIL, CHECK_PASS, decisionsOf, shownName } from '@flowbench/core';

/** A card's narrowest and widest width (canvas.css `.fb-block`); the name decides in between. */
export const CARD_MIN = 168;
export const CARD_MAX = 232;
/** Kept for callers that need one width before a card exists (a new block). */
export const CARD_W = CARD_MIN;
/** React Flow's own order of wires and blocks inside its viewport (its `zIndex` field, not CSS).
 *  A selected block is raised by 1000 (elevateNodesOnSelect); a peeked block goes as high, so it
 *  is never under the block it was opened from. Page stacking uses the --z-* tokens (ADR-0053). */
export const FLOW_Z = { wire: 0, peek: 1000 } as const;
/** Room between two columns: an arrow, the artifact name and the "+" of a hovered wire. */
export const COL_GAP = 64;
/** Room a dispatch or message wire needs: it always shows its mark (Wire.tsx `labelSize`, 44 px
 *  compact), puts the "+" 40 px past the mark's middle, keeps both right of a loop climbing from
 *  the same decision (14 px), and ends in an arrow: 22 + 40 + 10 + 14 on the mark's side, the
 *  same again on the other so the mark stays mid-wire, rounded up. */
export const MARKED_GAP = 160;
/** Room between two blocks joined by a wire of this kind. */
export const gapFor = (kind: Connection['kind']): number => (kind === 'dispatch' || kind === 'message' ? MARKED_GAP : COL_GAP);
/** Extra room before the End: its wire in keeps a "+" (insert into the flow) clear of the ports. */
const END_GAP = 24;
/** Room between two blocks in one column (a branch). */
const ROW_SEP = 40;

/** The card's rows, in flow px: padding, the name line, the reference line, an outcome row. */
export const CARD = { pad: 10, line: 20, ref: 22, outcome: 18, port: 16, padX: 12, icon: 16, gap: 8 } as const;
/** Trigger and End: one line, auto width (BPMN events are smaller than tasks). */
export const PILL = { h: 36, min: 72 } as const;

export interface Size {
  width: number;
  height: number;
}

/** The canvas area a layout should fit (world px at zoom 1). Kept for callers; Tidy never wraps. */
export interface Frame {
  width: number;
  height: number;
}

export const isPill = (step: Pick<Step, 'kind'>): boolean => step.kind === 'trigger' || step.kind === 'end';

/** The outcome ports a decision shows as words (Gate: its decisions; pass/fail: pass, fail). */
export function outcomeCount(step: Step): number {
  if (step.kind === 'gate') return step.decisions?.length ?? 2;
  if (step.kind === 'check') return 2;
  return 0;
}

/** True when the card has a second line naming what it uses (agent, script). */
export const hasRefLine = (step: Step): boolean => step.kind === 'agent' || step.kind === 'script' || step.kind === 'check' || step.kind === 'workflow';

/* ───── text width: the browser measures; tests (no DOM) use a generous per-character estimate ───── */
let ctx: CanvasRenderingContext2D | null | undefined;
let family = '';
function measure(text: string, size: number, weight: number): number {
  if (ctx === undefined) {
    ctx = typeof document !== 'undefined' && typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent) ? (document.createElement('canvas').getContext('2d') ?? null) : null;
    family = ctx ? getComputedStyle(document.body).fontFamily || 'system-ui' : '';
  }
  if (!ctx) return Math.ceil(text.length * size * (weight >= 600 ? 0.6 : 0.56));
  ctx.font = `${weight} ${size}px ${family}`;
  return Math.ceil(ctx.measureText(text).width);
}

/** Card width: the wider of the name line and the reference line, within CARD_MIN..CARD_MAX. A
 *  pill hugs its name. `ref` is the text of the second line (agent or script name, "+n", the peek). */
export function cardWidth(step: Step, ref = ''): number {
  const name = CARD.padX * 2 + CARD.icon + CARD.gap + measure(shownName(step), 14, 600) + 4;
  if (isPill(step)) return Math.max(PILL.min, name);
  const second = ref ? CARD.padX * 2 + 24 + measure(ref, 14, 400) + 4 : 0;
  return Math.min(CARD_MAX, Math.max(CARD_MIN, name, second));
}

/** A card's size before the DOM has measured it (the card is drawn to the same numbers). */
export function estimateSize(step: Step, _refRows = 1): Size {
  const outcomes = outcomeCount(step);
  const ports = Math.max(step.inputs?.length ?? 0, outcomes ? 0 : (step.outputs?.length ?? 0));
  const body = isPill(step) ? PILL.h : CARD.pad * 2 + CARD.line + (hasRefLine(step) ? CARD.ref : 0) + (outcomes ? outcomes * CARD.outcome + 2 : 0);
  return { width: cardWidth(step, refText(step)), height: Math.max(body, ports * CARD.port + 12) };
}

/** The second line's text as the card draws it (agent, script or sub-workflow; "+n" is short). */
export function refText(step: Step): string {
  switch (step.kind) {
    case 'agent':
      // room for a loose step's "≤n" (ADR-0068) when it has a done-when
      return `${step.agent} +9${step.doneWhen?.length ? ' ≤999 turns' : ''}`;
    case 'script':
    case 'check':
      return step.script;
    case 'workflow':
      return '00 blocks';
    default:
      return '';
  }
}

/** True for an After wire left out of the ranking: its target already waits on a waking wire. */
export function sharesColumn(wf: Workflow, c: Workflow['connections'][number]): boolean {
  return c.kind === 'after' && wf.connections.some((o) => o !== c && o.to.step === c.to.step && o.kind !== 'loop' && o.kind !== 'message' && o.kind !== 'after');
}

/** A decision's outcome dots, top down: the card draws them as fixed rows (BlockNode). Other
 *  blocks place their dots where their wires go (derive.ts `settle`), so they have no fixed order. */
function outcomeOrder(step: Step | undefined): readonly Slug[] {
  if (step?.kind === 'gate') return decisionsOf(step);
  if (step?.kind === 'check') return [CHECK_PASS, CHECK_FAIL];
  return [];
}

/** Where a wire leaves its sender, as a fraction of a row: a decision's first outcome a little
 *  above its middle, the last a little below; any other port on the middle. */
function portOffset(wf: Workflow, c: Connection): number {
  const outs = outcomeOrder(wf.steps.find((s) => s.id === c.from.step));
  const i = outs.indexOf(c.from.port ?? '');
  return i < 0 ? 0 : (i - (outs.length - 1) / 2) * 0.5;
}

/**
 * Tidy up: columns by how early a block can start (the longest chain of waking wires before it),
 * left-aligned and as wide as their widest card; the room after a column is what its widest wire
 * needs (`gapFor`). Within a column, blocks keep the row their inputs come from (the mean of their
 * feeders' rows, a decision's outcomes in the order the card draws them, so its wires never cross),
 * a block another one in its column waits for (an After) first, then the order they were added; one
 * row is one centre line, so a pill, a card and a gate on the main row line up.
 */
export function tidy(wf: Workflow, sizes: Map<Slug, Size>, _frame?: Frame): Record<Slug, { x: number; y: number }> {
  const ids = wf.steps.map((s) => s.id);
  const size = (id: Slug): Size => {
    const known = sizes.get(id);
    if (known) return known;
    const step = wf.steps.find((s) => s.id === id);
    return step ? estimateSize(step) : { width: CARD_MIN, height: PILL.h };
  };
  const ranking = wf.connections.filter((c) => c.kind !== 'loop' && c.kind !== 'message' && !sharesColumn(wf, c) && c.from.step !== c.to.step && ids.includes(c.from.step) && ids.includes(c.to.step));
  const feeds = new Map<Slug, Array<{ from: Slug; off: number }>>(ids.map((id) => [id, []]));
  for (const c of ranking) feeds.get(c.to.step)?.push({ from: c.from.step, off: portOffset(wf, c) });
  const predsOf = (id: Slug): Slug[] => (feeds.get(id) ?? []).map((f) => f.from);
  // Column: the longest chain before it (Kahn's order; a cycle without a loop goes last). Each pass
  // ranks at least one block, so there are at most as many passes as blocks.
  const rank = new Map<Slug, number>();
  const left = new Set(ids);
  for (let pass = 0; pass < ids.length && left.size; pass++) {
    const ready = [...left].filter((id) => predsOf(id).every((p) => rank.has(p) || !left.has(p) || p === id));
    const pick = ready.length ? ready : [...left].slice(0, 1);
    for (const id of pick) {
      rank.set(id, Math.max(-1, ...predsOf(id).flatMap((p) => rank.get(p) ?? [])) + 1);
      left.delete(id);
    }
  }
  const rankOf = (id: Slug): number => rank.get(id) ?? 0;
  const cols = Math.max(0, ...rank.values()) + 1;
  const waitedFor = (id: Slug) => wf.connections.some((c) => c.kind === 'after' && c.to.step === id && sharesColumn(wf, c));
  const row = new Map<Slug, number>();
  const colX: number[] = [];
  let x = 0;
  for (let k = 0; k < cols; k++) {
    const here = ids.filter((id) => rankOf(id) === k);
    const bary = (id: Slug) => {
      const r = (feeds.get(id) ?? []).flatMap((f) => {
        const at = row.get(f.from);
        return at === undefined ? [] : [at + f.off];
      });
      return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
    };
    here.sort((a, b) => bary(a) - bary(b) || Number(waitedFor(b)) - Number(waitedFor(a)) || ids.indexOf(a) - ids.indexOf(b));
    let next = Number.NEGATIVE_INFINITY;
    for (const id of here) {
      const r = Math.max(next, Math.round(bary(id) - 0.01));
      row.set(id, r);
      next = r + 1;
    }
    // The column of Ends keeps room on its wire in for the "+" that is always there.
    const ends = here.length > 0 && here.every((id) => wf.steps.find((s) => s.id === id)?.kind === 'end');
    const at = x + (ends && k > 0 ? END_GAP : 0);
    colX[k] = at;
    // The room after this column: what the widest-needing wire leaving it takes.
    const gap = Math.max(COL_GAP, ...wf.connections.filter((c) => c.kind !== 'loop' && rankOf(c.from.step) === k && rankOf(c.to.step) > k && here.includes(c.from.step)).map((c) => gapFor(c.kind)));
    x = at + Math.max(0, ...here.map((id) => size(id).width)) + gap;
  }
  const pitch = Math.max(...ids.map((id) => size(id).height)) + ROW_SEP;
  const out: Record<Slug, { x: number; y: number }> = {};
  for (const id of ids) out[id] = { x: colX[rankOf(id)] ?? 0, y: Math.round((row.get(id) ?? 0) * pitch - size(id).height / 2) };
  return out;
}

/* ───────── edits move only what comes after them ───────── */

export type Positions = Record<Slug, { x: number; y: number }>;

/** `start` and every block after it over waking wires (loops left out); none of `stop`. */
export function downstreamOf(wf: Workflow, start: Slug, stop: ReadonlySet<Slug> = new Set()): Set<Slug> {
  return reach(wf, start, stop, 'down');
}

/** `start` and every block before it over waking wires (loops left out). */
export function upstreamOf(wf: Workflow, start: Slug): Set<Slug> {
  return reach(wf, start, new Set(), 'up');
}

function reach(wf: Workflow, start: Slug, stop: ReadonlySet<Slug>, dir: 'up' | 'down'): Set<Slug> {
  const out = new Set<Slug>();
  const todo: Slug[] = [start];
  // Each block is taken once, so this ends after at most as many rounds as there are blocks.
  while (todo.length) {
    const id = todo.pop();
    if (id === undefined || out.has(id) || stop.has(id)) continue;
    out.add(id);
    for (const c of wf.connections) {
      if (c.kind === 'loop') continue;
      if (dir === 'down' && c.from.step === id) todo.push(c.to.step);
      if (dir === 'up' && c.to.step === id) todo.push(c.from.step);
    }
  }
  return out;
}

/** True when two cards at these places would be closer than a column gap side by side and share a row. */
function crowds(a: { x: number; y: number }, sa: Size, b: { x: number; y: number }, sb: Size): boolean {
  return a.x < b.x + sb.width + COL_GAP / 2 && b.x < a.x + sa.width + COL_GAP / 2 && a.y < b.y + sb.height + ROW_SEP / 2 && b.y < a.y + sa.height + ROW_SEP / 2;
}

/**
 * Moves `start` and every block after it right by `dx`. A block those would then crowd moves with
 * them, with what comes after it; the blocks in `fixed` never move. What comes before stays put
 * (tldraw, Figma: what you didn't touch stays where it was). Answers the blocks moved.
 */
export function pushRight(wf: Workflow, pos: Positions, size: (id: Slug) => Size, start: Slug, dx: number, fixed: ReadonlySet<Slug>): Set<Slug> {
  const moving = downstreamOf(wf, start, fixed);
  // Each round adds at least one block or stops: at most as many rounds as blocks.
  for (let round = 0; round < wf.steps.length; round++) {
    const hit = wf.steps.find((o) => {
      const po = pos[o.id];
      if (!po || moving.has(o.id) || fixed.has(o.id)) return false;
      return [...moving].some((m) => {
        const pm = pos[m];
        return pm !== undefined && crowds({ x: pm.x + dx, y: pm.y }, size(m), po, size(o.id));
      });
    });
    if (!hit) break;
    for (const id of downstreamOf(wf, hit.id, fixed)) moving.add(id);
  }
  for (const id of moving) {
    const p = pos[id];
    if (p) pos[id] = { x: p.x + dx, y: p.y };
  }
  return moving;
}

/** Makes the room a wire's kind needs between its two blocks (a dispatch shows its mark and a "+"):
 *  the receiver and what comes after it move right; nothing before moves. */
export function widen(wf: Workflow, pos: Positions, size: (id: Slug) => Size, c: Connection): void {
  const from = pos[c.from.step];
  const to = pos[c.to.step];
  if (c.kind === 'loop' || !from || !to || to.x <= from.x) return;
  const short = gapFor(c.kind) - (to.x - (from.x + size(c.from.step).width));
  if (short > 0) pushRight(wf, pos, size, c.to.step, short, new Set([...upstreamOf(wf, c.from.step), c.from.step]));
}

/**
 * After a block is taken out: `starts` (what it fed) and everything after them move left by at
 * most `dx`, and only as far as every wire into them from outside keeps its room and nothing else
 * in their rows comes closer than a column gap.
 */
export function pullLeft(wf: Workflow, pos: Positions, size: (id: Slug) => Size, starts: readonly Slug[], dx: number): void {
  const moving = new Set(starts.flatMap((s) => [...downstreamOf(wf, s)]));
  let room = dx;
  for (const c of wf.connections) {
    if (c.kind === 'loop' || !moving.has(c.to.step) || moving.has(c.from.step)) continue;
    const from = pos[c.from.step];
    const to = pos[c.to.step];
    if (from && to) room = Math.min(room, to.x - (from.x + size(c.from.step).width + gapFor(c.kind)));
  }
  for (const m of moving) {
    const pm = pos[m];
    if (!pm) continue;
    for (const o of wf.steps) {
      const po = pos[o.id];
      if (!po || moving.has(o.id) || po.x >= pm.x) continue;
      const rows = pm.y < po.y + size(o.id).height + ROW_SEP / 2 && po.y < pm.y + size(m).height + ROW_SEP / 2;
      if (rows) room = Math.min(room, pm.x - (po.x + size(o.id).width + COL_GAP));
    }
  }
  if (room <= 0) return;
  for (const id of moving) {
    const p = pos[id];
    if (p) pos[id] = { x: p.x - room, y: p.y };
  }
}

/**
 * A place for a block with no saved position, next to a neighbour that has one: right of the
 * block that feeds it, else left of the block it feeds, else under everything; moved down until
 * it covers nothing. Nothing else moves (tldraw, Figma: what you didn't touch stays put).
 */
export function placeNear(wf: Workflow, id: Slug, pos: Record<Slug, { x: number; y: number }>, sizes: (id: Slug) => Size): { x: number; y: number } {
  const from = wf.connections.find((c) => c.to.step === id && c.kind !== 'loop' && pos[c.from.step]);
  const to = wf.connections.find((c) => c.from.step === id && c.kind !== 'loop' && pos[c.to.step]);
  const all = Object.entries(pos);
  const w = sizes(id).width;
  let p = from
    ? { x: pos[from.from.step]!.x + sizes(from.from.step).width + COL_GAP, y: pos[from.from.step]!.y }
    : to
      ? { x: pos[to.to.step]!.x - w - COL_GAP, y: pos[to.to.step]!.y }
      : { x: Math.min(0, ...all.map(([, q]) => q.x)), y: Math.max(0, ...all.map(([k, q]) => q.y + sizes(k).height + ROW_SEP)) };
  const h = sizes(id).height;
  for (let i = 0; i < 40 && all.some(([k, q]) => q.x < p.x + w + 16 && p.x < q.x + sizes(k).width + 16 && q.y < p.y + h + 16 && q.y + sizes(k).height + 16 > p.y); i++) p = { x: p.x, y: p.y + 24 };
  return p;
}
