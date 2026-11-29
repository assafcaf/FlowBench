/**
 * doc → React Flow nodes and edges for one workflow. Pure, so it is tested without a DOM.
 * Nodes carry what the card draws (kind, name, agent chip, ≤ 3 references + "+n", ports with
 * their types, problem count); edges carry kind, the artifact chip and loop/dispatch marks.
 */
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import type { Connection, ConnectionKind, Diagnostic, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import type { Edge, Node } from '@xyflow/react';
import { connectionArtifact, entityOf } from '../store/ops';
import type { RefKind } from '../ui/types';
import { CTL_IN, CTL_IN_B, CTL_IN_T, CTL_OUT, CTL_OUT_B, CTL_OUT_T, IN, OUT } from './connect';
import { estimateSize, placeNear, tidy, type Frame, type Size } from './layout';
import { STEP, WIRE } from '../ui/types';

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
  const has = (kind: 'agent' | 'skill' | 'rule' | 'script', name: Slug) => !!entityOf(doc, kind, name);
  switch (s.kind) {
    case 'agent': {
      const a = doc.library.agents.find((x) => x.name === s.agent);
      const refs: Ref[] = [];
      const add = (kind: 'skill' | 'rule', name: Slug, added: boolean) => {
        if (!refs.some((r) => r.kind === kind && r.name === name)) refs.push({ kind, name, ...(added ? { added } : {}), ...(has(kind, name) ? {} : { missing: true }) });
      };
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

export function buildFlow(doc: WorkflowFile, wfId: Slug, diags: Diagnostic[], frame?: Frame): { nodes: BlockNode[]; edges: WireEdge[] } {
  const wf = doc.workflows.find((w) => w.id === wfId);
  if (!wf) return { nodes: [], edges: [] };
  const ports = workflowPorts(wf, doc.library);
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
      ariaLabel: `${STEP[s.kind].word} ${s.name}${main ? `, ${main.kind === 'workflow' ? 'runs' : 'uses'} ${main.name}` : ''}${errors ? `, ${errors} error${errors > 1 ? 's' : ''}` : ''}`,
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
      const name = (id: Slug) => wf.steps.find((s) => s.id === id)?.name ?? id;
      return {
        id: c.id,
        type: 'wire',
        ariaLabel: `${WIRE[c.kind].word} from ${name(c.from.step)}${c.from.port ? ` · ${c.from.port}` : ''} to ${name(c.to.step)}${c.to.port ? ` · ${c.to.port}` : ''}${art ? `, carries ${art}` : ''}`,
        source: c.from.step,
        target: c.to.step,
        sourceHandle: vertical ? (down ? CTL_OUT_B : CTL_OUT_T) : c.kind === 'after' || !c.from.port ? CTL_OUT : OUT + c.from.port,
        targetHandle: vertical ? (down ? CTL_IN_T : CTL_IN_B) : c.kind === 'after' || !c.to.port ? CTL_IN : IN + c.to.port,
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
        },
        zIndex: 0,
      };
    });

  return { nodes, edges };
}

/** Sizes estimated per step (before measurement), for Tidy up in tests. */
export const estimatedSizes = (wf: Workflow): Map<Slug, Size> => new Map(wf.steps.map((s) => [s.id, estimateSize(s, 1)]));
