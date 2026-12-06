/** Tidy up (round 4): one left-to-right row over the waking connections. Branches stack
 *  in their column, each column left-aligned; nothing wraps, so no wire runs back across the canvas
 *  except a loop (left out of the ranking, with messages: neither starts a step). An order-only
 *  After wire never adds a column: when its target already waits on a waking wire, the After is
 *  left out and the two blocks share a column (Summarize under Approve change). A long flow is a
 *  pan, not a second row. Card geometry lives here so the card (BlockNode) and the estimates
 *  agree: a card is as wide as its name (CARD_MIN..CARD_MAX); Trigger and End are small pills. */
import type { Slug, Step, Workflow } from '@flowbench/schema';
import { shownName } from '@flowbench/core';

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
      return `${step.agent} +9`;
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

/**
 * Tidy up: columns by how early a block can start (the longest chain of waking wires before it),
 * left-aligned, COL_GAP apart and as wide as their widest card. Within a column, blocks keep the
 * row their inputs come from (the mean of their feeders' rows), a block another one in its column
 * waits for (an After) first, then the order they were added; one row is one centre line, so a
 * pill, a card and a gate on the main row line up.
 */
export function tidy(wf: Workflow, sizes: Map<Slug, Size>, _frame?: Frame): Record<Slug, { x: number; y: number }> {
  const ids = wf.steps.map((s) => s.id);
  const size = (id: Slug) => sizes.get(id) ?? estimateSize(wf.steps.find((s) => s.id === id)!);
  const ranking = wf.connections.filter((c) => c.kind !== 'loop' && c.kind !== 'message' && !sharesColumn(wf, c) && c.from.step !== c.to.step && ids.includes(c.from.step) && ids.includes(c.to.step));
  const preds = new Map<Slug, Slug[]>(ids.map((id) => [id, []]));
  for (const c of ranking) preds.get(c.to.step)!.push(c.from.step);
  // Column: the longest chain before it (Kahn's order; a cycle without a loop goes last).
  const rank = new Map<Slug, number>();
  const left = new Set(ids);
  while (left.size) {
    const ready = [...left].filter((id) => preds.get(id)!.every((p) => rank.has(p) || !left.has(p) || p === id));
    const pick = ready.length ? ready : [[...left][0]!];
    for (const id of pick) {
      rank.set(id, Math.max(-1, ...preds.get(id)!.filter((p) => rank.has(p)).map((p) => rank.get(p)!)) + 1);
      left.delete(id);
    }
  }
  const cols = Math.max(0, ...rank.values()) + 1;
  const waitedFor = (id: Slug) => wf.connections.some((c) => c.kind === 'after' && c.to.step === id && sharesColumn(wf, c));
  const row = new Map<Slug, number>();
  const colX: number[] = [];
  let x = 0;
  for (let k = 0; k < cols; k++) {
    const here = ids.filter((id) => rank.get(id) === k);
    const bary = (id: Slug) => {
      const r = preds.get(id)!.filter((p) => row.has(p)).map((p) => row.get(p)!);
      return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
    };
    here.sort((a, b) => bary(a) - bary(b) || Number(waitedFor(b)) - Number(waitedFor(a)) || ids.indexOf(a) - ids.indexOf(b));
    let next = 0;
    for (const id of here) {
      const r = Math.max(next, Math.round(bary(id) - 0.01));
      row.set(id, r);
      next = r + 1;
    }
    // The column of Ends keeps room on its wire in for the "+" that is always there.
    const ends = here.length > 0 && here.every((id) => wf.steps.find((s) => s.id === id)!.kind === 'end');
    colX[k] = x + (ends && k > 0 ? END_GAP : 0);
    x = colX[k]! + Math.max(0, ...here.map((id) => size(id).width)) + COL_GAP;
  }
  const pitch = Math.max(...ids.map((id) => size(id).height)) + ROW_SEP;
  const out: Record<Slug, { x: number; y: number }> = {};
  for (const id of ids) out[id] = { x: colX[rank.get(id)!]!, y: Math.round(row.get(id)! * pitch - size(id).height / 2) };
  return out;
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
