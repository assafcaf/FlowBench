/**
 * doc → React Flow nodes and edges for one workflow. Pure, so it is tested without a DOM.
 * Nodes carry what the card draws (kind, name, agent chip, ≤ 3 references + "+n", ports with
 * their types, problem count); edges carry kind, the artifact chip and loop/dispatch marks.
 */
import { workflowPorts, type EffectivePort, shownName } from '@flowbench/core';
import type { Connection, ConnectionKind, Diagnostic, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import type { Edge, Node } from '@xyflow/react';
import { connectionArtifact, entityOf } from '../store/ops';
import type { RefKind } from '../ui/types';
import { CTL_IN, CTL_IN_B, CTL_IN_T, CTL_OUT, CTL_OUT_B, CTL_OUT_T, IN, OUT } from './connect';
import { CARD, FLOW_Z, estimateSize, hasRefLine, outcomeCount, placeNear, tidy, type Frame, type Size } from './layout';
import { STEP, WIRE } from '../ui/types';
import { asShown } from '../store/names';

export interface Ref {
  kind: RefKind;
  name: string;
  /** Not found where it should be (shown failing, sorted first). */
  missing?: boolean;
  /** Added by this block on top of its agent (an overlay). */
  added?: boolean;
}

export interface BlockData extends Record<string, unknown> {
  step: Step;
  workflow: Slug;
  /** The main reference (agent, script or nested workflow), drawn first. */
  main?: Ref;
  /** Up to 3 more references, failing first. */
  refs: Ref[];
  more: number;
  inputs: EffectivePort[];
  outputs: EffectivePort[];
  errors: number;
  warnings: number;
  /** Set when a dispatch starts this block: drawn as a stack. */
  stack?: { parallel: number; forEach?: string };
  /** Where each port's dot sits on the card's side (px from the top), ordered and lined up with
   *  the other end of its wires so they run straight and do not cross. Drawing only. */
  portY: { in: Record<string, number>; out: Record<string, number> };
}

export interface WireData extends Record<string, unknown> {
  conn: Connection;
  kind: ConnectionKind;
  artifact?: Slug;
  errors: number;
  /** Wires that go back (loops over the row, backward messages under it): the y they run at. */
  around?: number;
  /** Offset of the vertical run from the middle, so wires leaving one block do not merge. */
  lane: number;
  /** Leaves a reject / fail outcome (not a loop): the one wire drawn in colour. */
  no?: boolean;
  /** An After between two cards of one column: a short vertical link, not routed. */
  vertical?: boolean;
  /** Names its artifact at rest (the first wire from its port; zoom and room permitting). */
  named?: boolean;
  /** The wire into End: its "+" always shows (insert into the flow). */
  intoEnd?: boolean;
  /** Leaves a block a loop also leaves: the loop's climb crosses this wire near its start, so the
   *  wire's name and "+" keep clear of it. */
  loopOut?: boolean;
}

/** A reject / fail outcome port (a whole word: "note" is not "no"). */
export const isNoPort = (port: string): boolean => /^(reject|rejected|fail|failed|no|deny|denied)$/i.test(port);

/** The wire into End that an insert with nothing selected goes on: from the right-most block. */
export function endWire(wf: Workflow, pos: Record<Slug, { x: number; y: number }>): Connection | undefined {
  const ends = new Set(wf.steps.filter((s) => s.kind === 'end').map((s) => s.id));
  const into = wf.connections.filter((c) => ends.has(c.to.step) && c.kind !== 'loop' && c.kind !== 'message' && !isNoPort(c.from.port ?? ''));
  return into.sort((a, b) => (pos[b.from.step]?.x ?? 0) - (pos[a.from.step]?.x ?? 0) || (pos[a.from.step]?.y ?? 0) - (pos[b.from.step]?.y ?? 0))[0];
}

export type BlockNode = Node<BlockData, 'block'>;
export type WireEdge = Edge<WireData, 'wire'>;

const MAX_REFS = 3;

function refsOf(doc: WorkflowFile, s: Step): { main?: Ref; refs: Ref[] } {
  const has = (kind: 'agent' | 'skill' | 'rule' | 'script' | 'plugin', name: Slug) => !!entityOf(doc, kind, name);
  switch (s.kind) {
    case 'agent': {
      const a = doc.library.agents.find((x) => x.name === s.agent);
      const refs: Ref[] = [];
      const add = (kind: 'skill' | 'rule' | 'plugin', name: Slug, added: boolean) => {
        if (!refs.some((r) => r.kind === kind && r.name === name)) refs.push({ kind, name, ...(added ? { added } : {}), ...(has(kind, name) ? {} : { missing: true }) });
      };
      // Plugins first: the outside systems a block reaches (Jira, GitHub) say most about it.
      for (const n of a?.plugins ?? []) add('plugin', n, false);
      for (const n of a?.skills ?? []) add('skill', n, false);
      for (const n of s.skills ?? []) add('skill', n, true);
      for (const n of a?.rules ?? []) add('rule', n, false);
      for (const n of s.rules ?? []) add('rule', n, true);
      return { main: { kind: 'agent', name: s.agent, ...(a ? {} : { missing: true }) }, refs };
    }
    case 'script':
    case 'check':
      return { main: { kind: 'script', name: s.script, ...(has('script', s.script) ? {} : { missing: true }) }, refs: [] };
    case 'workflow': {
      const w = doc.workflows.find((x) => x.id === s.workflow);
      return { main: { kind: 'workflow', name: w?.name ?? s.workflow, ...(w ? {} : { missing: true }) }, refs: [] };
    }
    default:
      return { refs: [] };
  }
}

/** True when two cards drawn at these positions would overlap, or sit too close for the wire
 *  between them to show what it carries. */
export function layoutOverlaps(wf: Workflow, pos: Record<Slug, { x: number; y: number }>, gap = 40): boolean {
  const boxes = wf.steps.map((s) => ({ p: pos[s.id], sz: estimateSize(s, 1) })).filter((b) => b.p);
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const xo = a.p!.x < b.p!.x + b.sz.width + gap && b.p!.x < a.p!.x + a.sz.width + gap;
      const yo = a.p!.y < b.p!.y + b.sz.height && b.p!.y < a.p!.y + a.sz.height;
      if (xo && yo) return true;
    }
  return false;
}

/**
 * Positions for every step (round 3: nothing jumps). A workflow with no saved layout, or one too
 * tight for this app's cards, is tidied for display. Otherwise the saved places are kept and a
 * block without one goes next to its neighbour; nothing else moves.
 */
export function positionsOf(wf: Workflow, sizes: Map<Slug, Size> = new Map(), _frame?: Frame): Record<Slug, { x: number; y: number }> {
  const saved = wf.layout?.positions ?? {};
  const have = Object.fromEntries(wf.steps.filter((s) => saved[s.id]).map((s) => [s.id, saved[s.id]!]));
  if (!Object.keys(have).length || layoutOverlaps(wf, have)) return tidy(wf, sizes);
  const size = (id: Slug) => sizes.get(id) ?? estimateSize(wf.steps.find((s) => s.id === id)!);
  for (const s of wf.steps) if (!have[s.id]) have[s.id] = placeNear(wf, s.id, have, size);
  return have;
}

/** y of the i-th of n dots spread over a side of height h. */
export const spread = (i: number, n: number, h: number): number => Math.round((h * (i + 1)) / (n + 1));

/** Where a decision's i-th outcome dot sits (its row of words). */
export const outcomeY = (step: Step, i: number): number => CARD.pad + CARD.line + (hasRefLine(step) ? CARD.ref : 0) + 2 + i * CARD.outcome + CARD.outcome / 2;

/** Dots on one side, in the wanted order, one port pitch apart and inside the card: as many as
 *  possible exactly at their wanted y (a straight wire), the rest as near it as they can be. */
export function settle(want: Array<{ name: string; y: number }>, h: number): Record<string, number> {
  const g = CARD.port;
  const order = want.map((w, i) => ({ ...w, i })).sort((a, b) => a.y - b.y || a.i - b.i);
  const n = order.length;
  const ws = order.map((w) => w.y);
  const ok = (ys: number[]) => ys.every((y, i) => y >= 8 - 0.01 && y <= h - 8 + 0.01 && (!i || y - ys[i - 1]! >= g - 0.01));
  // Anchor one dot at its wanted y and pack the others around it; or pack all from the top.
  const fit = (anchor: number): number[] => {
    const ys = ws.map((y) => Math.min(Math.max(y, 8), h - 8));
    if (anchor < 0) {
      for (let i = 1; i < n; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + g);
      for (let i = n - 1; i >= 0; i--) ys[i] = Math.min(ys[i]!, i < n - 1 ? ys[i + 1]! - g : h - 8);
      for (let i = 0; i < n; i++) ys[i] = Math.max(ys[i]!, i ? ys[i - 1]! + g : 8);
      return ys;
    }
    for (let i = anchor + 1; i < n; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + g);
    for (let i = anchor - 1; i >= 0; i--) ys[i] = Math.min(ys[i]!, ys[i + 1]! - g);
    return ys;
  };
  const cost = (ys: number[]) => ys.reduce((c, y, i) => c + (Math.abs(y - ws[i]!) > 0.5 ? 1000 : 0) + Math.abs(y - ws[i]!), 0);
  let best = fit(-1);
  for (let i = 0; i < n; i++) {
    const ys = fit(i);
    if (ok(ys) && cost(ys) < cost(best)) best = ys;
  }
  return Object.fromEntries(order.map((w, i) => [w.name, Math.round(best[i]!)]));
}

export function buildFlow(raw: WorkflowFile, wfId: Slug, diags: Diagnostic[], frame?: Frame): { nodes: BlockNode[]; edges: WireEdge[] } {
  // Drawn as shown: blocks carry the names and ports they get from what they run (ADR-0052).
  const doc = asShown(raw);
  const wf = doc.workflows.find((w) => w.id === wfId);
  if (!wf) return { nodes: [], edges: [] };
  const ports = workflowPorts(wf, doc);
  const pos = positionsOf(wf, new Map(), frame);
  const outPort = (c: Connection) => c.from.port ?? '';
  const here = diags.filter((d) => d.at.workflow === wfId);
  const connIdsOf = new Map<Slug, Set<Slug>>();
  for (const c of wf.connections) {
    for (const id of [c.from.step, c.to.step]) (connIdsOf.get(id) ?? connIdsOf.set(id, new Set()).get(id)!).add(c.id);
  }

  const seen = new Set<Slug>();
  const nodes: BlockNode[] = [];
  // Flow order (columns left to right, then top down): Tab walks the blocks in reading order.
  const order = [...wf.steps].sort((a, b) => (pos[a.id]?.x ?? 0) - (pos[b.id]?.x ?? 0) + ((pos[a.id]?.y ?? 0) - (pos[b.id]?.y ?? 0)) / 10000);
  const width = (id: Slug) => estimateSize(wf.steps.find((s) => s.id === id)!).width;
  for (const s of order) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const { main, refs } = refsOf(doc, s);
    refs.sort((a, b) => Number(!!b.missing) - Number(!!a.missing));
    const mine = here.filter((d) => d.at.step === s.id);
    const dispatches = wf.connections.filter((c) => c.kind === 'dispatch' && c.to.step === s.id);
    const p = ports.get(s.id) ?? { inputs: [], outputs: [] };
    const fe = dispatches.find((c) => c.forEach)?.forEach;
    const errors = mine.filter((d) => d.level === 'error').length;
    nodes.push({
      id: s.id,
      type: 'block',
      ariaLabel: `${STEP[s.kind].word} ${shownName(s)}${main ? `, ${main.kind === 'workflow' ? 'runs' : 'uses'} ${main.name}` : ''}${errors ? `, ${errors} error${errors > 1 ? 's' : ''}` : ''}`,
      position: pos[s.id] ?? { x: 0, y: 0 },
      data: {
        step: s,
        workflow: wfId,
        ...(main ? { main } : {}),
        refs: refs.slice(0, MAX_REFS),
        more: Math.max(0, refs.length - MAX_REFS),
        inputs: p.inputs,
        outputs: p.outputs,
        errors,
        warnings: mine.filter((d) => d.level === 'warning').length,
        ...(dispatches.length ? { stack: { parallel: Math.max(...dispatches.map((c) => c.fanOut ?? 1)), ...(fe ? { forEach: fe } : {}) } } : {}),
        portY: { in: {}, out: {} },
      },
    });
  }

  /** An After between two cards whose left edges line up: drawn as a short vertical link. */
  const sameColumn = (c: Connection) => c.kind === 'after' && !!pos[c.to.step] && !!pos[c.from.step] && Math.abs(pos[c.to.step]!.x - pos[c.from.step]!.x) < 2;

  // Loops run above the blocks they span (stacked loops step up); a message that goes back
  // (its receiver is not to the right) runs under them.
  const around = new Map<Slug, number>();
  const height = (id: Slug) => estimateSize(wf.steps.find((s) => s.id === id)!, 1).height;
  /** The blocks a wire runs past: between its ends, in the rows its ends sit in. */
  const span = (c: Connection) => {
    const a = pos[c.to.step]?.x ?? 0;
    const b = pos[c.from.step]?.x ?? 0;
    const [lo, hi] = [Math.min(a, b), Math.max(a + width(c.to.step), b + width(c.from.step))];
    const ya = pos[c.to.step]?.y ?? 0;
    const yb = pos[c.from.step]?.y ?? 0;
    const [top, bottom] = [Math.min(ya, yb), Math.max(ya + height(c.to.step), yb + height(c.from.step))];
    return wf.steps.filter((s) => {
      const p = pos[s.id];
      return p && p.x + width(s.id) >= lo && p.x <= hi && p.y < bottom && p.y + height(s.id) > top;
    });
  };
  // Loops whose spans share a block step up, one lane each.
  const laid: Array<Set<Slug>> = [];
  wf.connections
    .filter((c) => c.kind === 'loop')
    .forEach((c) => {
      const mine = span(c);
      const ids = new Set(mine.map((s) => s.id));
      const under = laid.filter((o) => [...ids].some((id) => o.has(id))).length;
      laid.push(ids);
      around.set(c.id, Math.min(...mine.map((s) => pos[s.id]!.y)) - 30 - under * 22);
    });
  wf.connections
    .filter((c) => c.kind === 'message' && (pos[c.to.step]?.x ?? 0) < (pos[c.from.step]?.x ?? 0) + width(c.from.step) + 20)
    .forEach((c, i) => around.set(c.id, Math.max(...span(c).map((s) => pos[s.id]!.y + estimateSize(s, 1).height)) + 26 + i * 18));

  // A wire to a block on a later row (a wrapped layout) runs in the gap over the target's row,
  // above that row's loop lane.
  wf.connections
    .filter((c) => c.kind !== 'loop' && !around.has(c.id) && pos[c.to.step] && pos[c.from.step] && !sameColumn(c) && pos[c.to.step]!.x < pos[c.from.step]!.x + width(c.from.step) && pos[c.to.step]!.y > pos[c.from.step]!.y + 60)
    .forEach((c, i) => {
      const toY = pos[c.to.step]!.y;
      const row = wf.steps.filter((s) => pos[s.id] && Math.abs(pos[s.id]!.y - toY) < 80).map((s) => pos[s.id]!.y);
      around.set(c.id, Math.min(...row) - 72 - (i % 4) * 12);
    });

  // Lanes: wires leaving one block spread their vertical runs apart.
  const lane = new Map<Slug, number>();
  for (const s of wf.steps) {
    const outs = wf.connections.filter((c) => c.from.step === s.id && !around.has(c.id)).sort((a, b) => (pos[a.to.step]?.y ?? 0) - (pos[b.to.step]?.y ?? 0));
    outs.forEach((c, i) => lane.set(c.id, (i - (outs.length - 1) / 2) * 12));
  }

  // Port dots (drawing only): an output faces the blocks its wires go to, an input lines up with
  // the dot that feeds it, so a wire between two blocks runs straight and wires do not cross.
  const flows = (c: Connection) => c.kind !== 'loop' && c.kind !== 'after' && !around.has(c.id) && !sameColumn(c) && !!pos[c.from.step] && !!pos[c.to.step];
  const portY = new Map<Slug, BlockData['portY']>();
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const outAbs = (c: Connection): number => {
    const st = wf.steps.find((x) => x.id === c.from.step)!;
    const y0 = pos[c.from.step]!.y;
    const outs = ports.get(st.id)?.outputs ?? [];
    if (outcomeCount(st)) return y0 + outcomeY(st, Math.max(0, outs.findIndex((o) => o.name === c.from.port)));
    return y0 + (portY.get(st.id)?.out[c.from.port ?? ''] ?? height(st.id) / 2);
  };
  for (const s of order) {
    const y0 = pos[s.id]?.y ?? 0;
    const h = height(s.id);
    const outs = ports.get(s.id)?.outputs ?? [];
    const want = outs.map((o, i) => {
      const to = wf.connections.filter((c) => flows(c) && c.from.step === s.id && c.from.port === o.name);
      return { name: o.name, y: to.length ? mean(to.map((c) => pos[c.to.step]!.y + height(c.to.step) / 2)) - y0 : spread(i, outs.length, h) };
    });
    portY.set(s.id, { in: {}, out: outcomeCount(s) ? {} : settle(want, h) });
  }
  for (const s of order) {
    const y0 = pos[s.id]?.y ?? 0;
    const h = height(s.id);
    const ins = ports.get(s.id)?.inputs ?? [];
    const want = ins.map((pi, i) => {
      const from = wf.connections.filter((c) => flows(c) && c.to.step === s.id && c.to.port === pi.name);
      return { name: pi.name, y: from.length ? mean(from.map(outAbs)) - y0 : spread(i, ins.length, h) };
    });
    portY.get(s.id)!.in = settle(want, h);
  }
  for (const n of nodes) n.data.portY = portY.get(n.id) ?? { in: {}, out: {} };

  const named = new Set<string>();
  const toEnd = endWire(wf, pos)?.id;
  const edges: WireEdge[] = wf.connections
    .filter((c) => seen.has(c.from.step) && seen.has(c.to.step))
    .map((c) => {
      const vertical = sameColumn(c);
      const down = vertical && pos[c.to.step]!.y > pos[c.from.step]!.y;
      const first = c.kind !== 'loop' && c.kind !== 'after' && !named.has(`${c.from.step}.${c.from.port}`);
      named.add(`${c.from.step}.${c.from.port}`);
      const art = connectionArtifact(doc, wf, c);
      const name = (id: Slug) => {
        const s = wf.steps.find((x) => x.id === id);
        return s ? shownName(s) : id;
      };
      return {
        id: c.id,
        type: 'wire',
        ariaLabel: `${WIRE[c.kind].word} from ${name(c.from.step)}${c.from.port ? ` · ${c.from.port}` : ''} to ${name(c.to.step)}${c.to.port ? ` · ${c.to.port}` : ''}${art ? `, carries ${art}` : ''}`,
        source: c.from.step,
        target: c.to.step,
        sourceHandle: vertical ? (down ? CTL_OUT_B : CTL_OUT_T) : c.kind === 'after' || !c.from.port ? CTL_OUT : OUT + c.from.port,
        // A loop comes down into the top of the block it retries (it runs over the row).
        targetHandle: vertical ? (down ? CTL_IN_T : CTL_IN_B) : c.kind === 'loop' ? CTL_IN_T : c.kind === 'after' || !c.to.port ? CTL_IN : IN + c.to.port,
        data: {
          conn: c,
          kind: c.kind,
          ...(art ? { artifact: art } : {}),
          errors: here.filter((d) => d.at.connection === c.id && d.level === 'error').length,
          ...(around.has(c.id) ? { around: around.get(c.id)! } : {}),
          lane: lane.get(c.id) ?? 0,
          ...(c.kind !== 'loop' && isNoPort(outPort(c)) ? { no: true } : {}),
          ...(vertical ? { vertical } : {}),
          ...(first && art ? { named: true } : {}),
          ...(c.id === toEnd ? { intoEnd: true } : {}),
          ...(c.kind !== 'loop' && wf.connections.some((o) => o.kind === 'loop' && o.from.step === c.from.step) ? { loopOut: true } : {}),
        },
        zIndex: FLOW_Z.wire,
      };
    });

  return { nodes, edges };
}

/** Sizes estimated per step (before measurement), for Tidy up in tests. */
export const estimatedSizes = (wf: Workflow): Map<Slug, Size> => new Map(wf.steps.map((s) => [s.id, estimateSize(s, 1)]));
