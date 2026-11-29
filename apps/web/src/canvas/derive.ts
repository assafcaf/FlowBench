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
import { CTL_IN, CTL_OUT, IN, OUT } from './connect';
import { CARD_W, COL_GAP, estimateSize, tidy, type Frame, type Size } from './layout';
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
  /** Short detail line (trigger command, gate question, end result). */
  detail?: string;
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

function detailOf(s: Step): string | undefined {
  switch (s.kind) {
    case 'trigger':
      return s.on === 'called' ? 'Called by its parent' : `/${s.command ?? s.id}${s.on !== 'manual' ? ` · ${s.on}` : ''}`;
    case 'gate':
      return s.question;
    case 'end':
      return s.result && s.result !== 'success' ? `Ends: ${s.result}` : undefined;
    default:
      return undefined;
  }
}

/** True when two cards drawn at these positions would overlap, or sit too close for the wire
 *  between them to show what it carries. */
export function layoutOverlaps(wf: Workflow, pos: Record<Slug, { x: number; y: number }>, gap = COL_GAP - 16): boolean {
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
 * Positions for every step: the saved layout when it is complete and its cards do not overlap
 * at this app's card size; otherwise a Tidy up (shown, not saved until something moves).
 */
export function positionsOf(wf: Workflow, sizes: Map<Slug, Size> = new Map(), frame?: Frame): Record<Slug, { x: number; y: number }> {
  const saved = wf.layout?.positions ?? {};
  if (wf.steps.every((s) => saved[s.id]) && !layoutOverlaps(wf, saved)) return saved;
  const auto = tidy(wf, sizes, frame);
  if (layoutOverlaps(wf, saved)) return auto;
  return Object.fromEntries(wf.steps.map((s) => [s.id, saved[s.id] ?? auto[s.id]!]));
}

export function buildFlow(doc: WorkflowFile, wfId: Slug, diags: Diagnostic[], frame?: Frame): { nodes: BlockNode[]; edges: WireEdge[] } {
  const wf = doc.workflows.find((w) => w.id === wfId);
  if (!wf) return { nodes: [], edges: [] };
  const ports = workflowPorts(wf, doc.library);
  const pos = positionsOf(wf, new Map(), frame);
  const here = diags.filter((d) => d.at.workflow === wfId);
  const connIdsOf = new Map<Slug, Set<Slug>>();
  for (const c of wf.connections) {
    for (const id of [c.from.step, c.to.step]) (connIdsOf.get(id) ?? connIdsOf.set(id, new Set()).get(id)!).add(c.id);
  }

  const seen = new Set<Slug>();
  const nodes: BlockNode[] = [];
  for (const s of wf.steps) {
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
        ...(detailOf(s) ? { detail: detailOf(s)! } : {}),
      },
    });
  }

  // Loops run above the blocks they span (stacked loops step up); a message that goes back
  // (its receiver is not to the right) runs under them.
  const around = new Map<Slug, number>();
  const height = (id: Slug) => estimateSize(wf.steps.find((s) => s.id === id)!, 1).height;
  /** The blocks a wire runs past: between its ends, in the rows its ends sit in. */
  const span = (c: Connection) => {
    const a = pos[c.to.step]?.x ?? 0;
    const b = pos[c.from.step]?.x ?? 0;
    const [lo, hi] = [Math.min(a, b), Math.max(a, b) + CARD_W];
    const ya = pos[c.to.step]?.y ?? 0;
    const yb = pos[c.from.step]?.y ?? 0;
    const [top, bottom] = [Math.min(ya, yb), Math.max(ya + height(c.to.step), yb + height(c.from.step))];
    return wf.steps.filter((s) => {
      const p = pos[s.id];
      return p && p.x + CARD_W >= lo && p.x <= hi && p.y < bottom && p.y + height(s.id) > top;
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
      around.set(c.id, Math.min(...mine.map((s) => pos[s.id]!.y)) - 34 - under * 18);
    });
  wf.connections
    .filter((c) => c.kind === 'message' && (pos[c.to.step]?.x ?? 0) < (pos[c.from.step]?.x ?? 0) + CARD_W + 40)
    .forEach((c, i) => around.set(c.id, Math.max(...span(c).map((s) => pos[s.id]!.y + estimateSize(s, 1).height)) + 26 + i * 18));

  // A wire to a block on a later row (a wrapped layout) runs in the gap over the target's row,
  // above that row's loop lane.
  wf.connections
    .filter((c) => c.kind !== 'loop' && !around.has(c.id) && pos[c.to.step] && pos[c.from.step] && pos[c.to.step]!.x < pos[c.from.step]!.x + CARD_W && pos[c.to.step]!.y > pos[c.from.step]!.y + 60)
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

  const edges: WireEdge[] = wf.connections
    .filter((c) => seen.has(c.from.step) && seen.has(c.to.step))
    .map((c) => {
      const art = connectionArtifact(doc, wf, c);
      const name = (id: Slug) => wf.steps.find((s) => s.id === id)?.name ?? id;
      return {
        id: c.id,
        type: 'wire',
        ariaLabel: `${WIRE[c.kind].word} from ${name(c.from.step)}${c.from.port ? ` · ${c.from.port}` : ''} to ${name(c.to.step)}${c.to.port ? ` · ${c.to.port}` : ''}${art ? `, carries ${art}` : ''}`,
        source: c.from.step,
        target: c.to.step,
        sourceHandle: c.kind === 'after' || !c.from.port ? CTL_OUT : OUT + c.from.port,
        targetHandle: c.kind === 'after' || !c.to.port ? CTL_IN : IN + c.to.port,
        data: {
          conn: c,
          kind: c.kind,
          ...(art ? { artifact: art } : {}),
          errors: here.filter((d) => d.at.connection === c.id && d.level === 'error').length,
          ...(around.has(c.id) ? { around: around.get(c.id)! } : {}),
          lane: lane.get(c.id) ?? 0,
        },
        zIndex: 0,
      };
    });

  return { nodes, edges };
}

/** Sizes estimated per step (before measurement), for Tidy up in tests. */
export const estimatedSizes = (wf: Workflow): Map<Slug, Size> => new Map(wf.steps.map((s) => [s.id, estimateSize(s, 1)]));
