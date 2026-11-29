/**
 * The workflow canvas (docs/03 §3.2), a construction tool (expert review 2026-11-29, canvas
 * F1–F3/F6, a11y F2/F7; round 3: say it once):
 * - a wire dropped on empty canvas opens the quick-add; dropped on a block body it picks or
 *   makes the matching input port; a refused wire always says why;
 * - a click selects (chips included); Ctrl/⌘-click on a chip opens its entity;
 * - React Flow's selection IS `ui.selection` (Enter on a focused block shows it in the
 *   inspector, Delete acts on the focused one);
 * - Fit shows the whole flow; the first view keeps text readable and pans instead;
 * - floating chrome is one tool rail (top left), one zoom bar and one status button: the
 *   workflow's name, the draft and Undo live in the header.
 * Nodes and edges are derived from the doc each render; positions land in `workflow.layout`
 * when a drag or a key move ends, and the shown layout is frozen into the draft on the first
 * edit, so nothing you did not touch moves.
 */
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  type Connection as RFConnection,
  type Edge,
  type EdgeChange,
  type FinalConnectionState,
  type IsValidConnection,
  type NodeChange,
  type Viewport,
  useViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import './canvas.css';
import type { Slug } from '@flowbench/schema';
import { workflowPorts } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor, type EditorState } from '../store/editor';
import { addConnection, inputFor, outputFor, setPosition, wfOf, type WireEnd } from '../store/ops';
import { editThen } from '../ui/editGate';
import { useDiagnostics, errorsOf, warningsOf } from '../validate/diagnostics';
import { ValidateDrawer } from '../validate/ValidateDrawer';
import { enterWorkflow, quickAfter } from './actions';
import { useTrail } from '../shell/WorkflowNav';
import { BlockNode } from './BlockNode';
import { ConnectionLine } from './ConnectionLine';
import { ContextMenu, openMenuAt } from './ContextMenu';
import { IN, OUT, kindFor, probeConnection } from './connect';
import { buildFlow, layoutOverlaps, type BlockNode as BlockNodeT, type WireEdge } from './derive';
import { CANVAS_KEYS, useCanvasKeys } from './keys';
import { CARD_W, tidy, type Size } from './layout';
import { QuickAdd, quickFromDrop } from './QuickAdd';
import { openChipAt } from './RefChip';
import { hoverWire, useCanvasUi, view } from './ui';
import { labelSize, RoutesContext, Wire, WireMarkers } from './Wire';
import { routeWires, type WireIn } from './route';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { layoutStore, useLayout } from '../shell/layout';
import { useWireReason } from './wireReason';

const nodeTypes = { block: BlockNode };
const edgeTypes = { wire: Wire };
/** Fit never goes below this; past it the cards switch to their far view (name and kind). */
const MIN_FIT = 0.4;
/** Below this zoom the cards drop what they use, which would be under 9 px. */
const FAR = 0.62;
/** At or above this zoom, port names show on every card. */
const NEAR = 1.1;
/** Room the floating chrome takes: the tool rail (left), the zoom bar and status (bottom). */
const TOP = 24;
const BOTTOM = 64;
const LEFT = 64;
/** The first view of a workflow keeps card text at 12 px or more; Fit shows it all. */
const READABLE = 0.92;

/** True for the Trigger → End a new workflow starts as (ops.addWorkflow): two blocks, one After. */
function isBareSeed(doc: WorkflowFile, wfId: string): boolean {
  const wf = wfOf(doc, wfId);
  if (!wf || wf.steps.length !== 2 || wf.connections.length !== 1) return false;
  const [t, e] = wf.steps;
  const c = wf.connections[0]!;
  return t?.kind === 'trigger' && t.on !== 'called' && !t.outputs?.length && e?.kind === 'end' && !e.inputs?.length && c.kind === 'after' && c.from.step === t.id && c.to.step === e.id;
}

/** A new workflow arrives as Trigger → End joined by a hand-off of the request, so a block put
 *  on that wire is wired at once (ux-research F1). Applied in place, in the same undo step as the
 *  edit that made the workflow. */
function seed(doc: WorkflowFile, wfId: string): WorkflowFile {
  const d = structuredClone(doc);
  const wf = wfOf(d, wfId)!;
  const [t, e] = wf.steps;
  const art = d.library.artifacts.some((a) => a.name === 'request') ? { artifact: 'request' } : {};
  if (t?.kind === 'trigger') t.outputs = [{ name: 'request', ...art }];
  if (e?.kind === 'end') e.inputs = [{ name: 'request', ...art }];
  const c = wf.connections[0]!;
  wf.connections = [{ id: c.id, kind: 'handoff', from: { step: t!.id, port: 'request' }, to: { step: e!.id, port: 'request' } }];
  return d;
}

/**
 * Watched once for the session (across canvas remounts and on every screen):
 * - a new workflow is seeded joined (Home, the picker), in the same undo step as its creation;
 * - the shown layout is frozen into the draft on the first edit (freezeShown);
 * - an Undo toast acts on the workflow it was raised in: it does not follow you into another.
 */
let watching = false;
function watchEdits(): void {
  if (watching) return;
  try {
    editor();
  } catch {
    return; // not installed yet: the canvas installs it when it mounts
  }
  watching = true;
  let raisedIn: string | undefined;
  editor().subscribe((s, prev) => {
    if (isEdit(s, prev)) {
      const bare = s.doc.workflows.filter((w) => isBareSeed(s.doc, w.id) && !isBareSeed(prev.doc, w.id) && !wfOf(prev.doc, w.id));
      if (bare.length) return editor().setState({ doc: bare.reduce((d, w) => seed(d, w.id), s.doc) });
      freezeShown(s, prev);
    }
    if (s.ui.toast !== prev.ui.toast) raisedIn = s.ui.toast?.undo ? currentWorkflow(s) : undefined;
    else if (raisedIn && s.ui.toast?.undo && currentWorkflow(s) !== raisedIn) {
      raisedIn = undefined;
      s.setUi({ toast: null });
    }
  });
}

/** True when an edit (not an undo, a redo or a load) changed the doc. */
const isEdit = (s: EditorState, prev: EditorState) => !!s.draft && s.draft === prev.draft && s.doc !== prev.doc && s.future.length === 0 && s.doc !== prev.future[0];

/**
 * Freezes what the canvas shows into the draft on the first edit that leaves the layout alone
 * (canvas F1): a tidied-for-display layout would otherwise re-tidy around every add, delete or
 * rewire and move blocks nobody touched. Written in place, in the same undo step as the edit.
 */
function freezeShown(s: EditorState, prev: EditorState): void {
  const wfId = view.wf;
  if (!wfId || !isEdit(s, prev)) return;
  const wf = wfOf(s.doc, wfId);
  const was = wfOf(prev.doc, wfId);
  if (!wf || !was) return;
  const saved = wf.layout?.positions ?? {};
  const old = was.layout?.positions ?? {};
  const same = (a?: { x: number; y: number }, b?: { x: number; y: number }) => a?.x === b?.x && a?.y === b?.y;
  // The edit placed blocks itself (a drag, Tidy up, a block put on a wire): leave it.
  if (wf.steps.some((x) => !same(saved[x.id], old[x.id]) && was.steps.some((y) => y.id === x.id))) return;
  const complete = wf.steps.every((x) => saved[x.id]);
  if (complete && !layoutOverlaps(wf, saved)) return;
  const shown = view.positions;
  const positions = { ...saved };
  for (const x of wf.steps) if (shown[x.id]) positions[x.id] = shown[x.id]!;
  const doc = { ...s.doc, workflows: s.doc.workflows.map((w) => (w.id === wfId ? { ...w, layout: { ...(w.layout ?? {}), positions } } : w)) };
  editor().setState({ doc });
}

export function CanvasScreen() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}

const ARIA = {
  'node.a11yDescription.default': 'Enter shows the block in the inspector. Arrow keys move it while editing. Delete removes it, with Undo.',
  'node.a11yDescription.keyboardDisabled': 'Enter shows the block in the inspector. Delete removes it, with Undo.',
  'node.a11yDescription.ariaLiveMessage': ({ direction }: { direction: string; x: number; y: number }) => `Moved the block ${direction}.`,
  'edge.a11yDescription.default': 'Enter shows the connection in the inspector. Delete removes it, with Undo.',
  'handle.ariaLabel': 'Port: drag to connect',
};

function CanvasInner() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const selection = useEditor((s) => s.ui.selection);
  const drawer = useEditor((s) => s.ui.drawer);
  const focus = useEditor((s) => s.ui.focus);
  const tidyTick = useEditor((s) => s.ui.tidyTick);
  const fitTick = useEditor((s) => s.ui.fitTick);
  const editing = useEditor((s) => !!s.draft);
  const diags = useDiagnostics();
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const trail = useTrail();
  useCanvasKeys();

  const derived = useMemo(() => buildFlow(doc, wfId, diags), [doc, wfId, diags]);

  useEffect(watchEdits, []);
  const [nodes, setNodes] = useState<BlockNodeT[]>([]);
  const peek = useCanvasUi((s) => s.peek);
  const measured = useRef(new Map<Slug, Size>());

  // Merge derived nodes with React Flow's measurements and the store's selection.
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return derived.nodes.map((n) => {
        const o = old.get(n.id);
        return { ...n, ...(o?.measured ? { measured: o.measured } : {}), ...(o?.dragging ? { position: o.position, dragging: true } : {}), selected: selection?.kind === 'step' && selection.id === n.id, ...(peek === n.id ? { zIndex: 1000 } : {}) };
      });
    });
  }, [derived.nodes, selection, peek]);

  const edges = useMemo(
    () => derived.edges.map((e) => ({ ...e, selected: selection?.kind === 'connection' && selection.id === e.id })),
    [derived.edges, selection],
  );

  // Routes for every wire from the measured ports, labels placed where nothing else is.
  const routes = useMemo(() => {
    const boxes = nodes.map((n) => ({ x: n.position.x, y: n.position.y, w: n.measured?.width ?? CARD_W, h: n.measured?.height ?? 60 }));
    const at = new Map(nodes.map((n) => [n.id, n]));
    const end = (node: string, handle: string | null | undefined, type: 'source' | 'target') => {
      const n = at.get(node);
      const hb = rf.getInternalNode(node)?.internals.handleBounds?.[type]?.find((h) => h.id === handle);
      if (!n || !hb) return undefined;
      return { x: n.position.x + hb.x + (type === 'source' ? hb.width : 0), y: n.position.y + hb.y + hb.height / 2 };
    };
    const wires: WireIn[] = [];
    for (const e of derived.edges) {
      const a = end(e.source, e.sourceHandle, 'source');
      const b = end(e.target, e.targetHandle, 'target');
      if (!a || !b || !e.data || e.data.kind === 'loop') continue; // a loop is an arc of its own
      const label = labelSize(e.data);
      wires.push({ id: e.id, sx: a.x, sy: a.y, tx: b.x, ty: b.y, lane: e.data.lane, ...(e.data.around !== undefined ? { around: e.data.around } : {}), ...(label ? { label } : {}) });
    }
    return routeWires(wires, boxes);
  }, [nodes, derived.edges, rf]);

  // What the canvas shows, for actions that place blocks among them.
  view.wf = wfId;
  view.positions = Object.fromEntries(nodes.map((n) => [n.id, n.position]));
  view.sizes = new Map(nodes.map((n) => [n.id, { width: n.measured?.width ?? CARD_W, height: n.measured?.height ?? 120 }]));
  view.toScreen = (p) => rf.flowToScreenPosition(p);
  view.centre = () => {
    const r = wrap.current?.getBoundingClientRect();
    return r ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 };
  };
  view.inView = (p, w, h) => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r) return true;
    const a = rf.flowToScreenPosition(p);
    const b = rf.flowToScreenPosition({ x: p.x + w, y: p.y + h });
    return a.x >= r.left && a.y >= r.top + TOP && b.x <= r.right && b.y <= r.bottom - BOTTOM;
  };

  // Arrow keys move a selected block one step per press; fold a run of presses into one undo.
  const lastArrow = useRef(0);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key.startsWith('Arrow')) lastArrow.current = Date.now();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChange<BlockNodeT>[]) => {
      const done: Array<{ id: string; x: number; y: number }> = [];
      let picked: string | null | undefined;
      for (const c of changes) {
        if (c.type === 'position' && c.dragging === false && c.position) done.push({ id: c.id, ...c.position });
        if (c.type === 'dimensions' && c.dimensions) measured.current.set(c.id, { width: c.dimensions.width, height: c.dimensions.height });
        // React Flow's own selection (a click, Enter or Space on a focused block) is the app's.
        if (c.type === 'select') picked = c.selected ? c.id : picked === undefined ? null : picked;
      }
      if (picked) editor().getState().select({ kind: 'step', id: picked });
      const keep = changes.filter((c) => c.type !== 'select' && c.type !== 'remove');
      setNodes((ns) => {
        const next = applyNodeChanges(keep, ns);
        if (!done.length) return next;
        // A drag or a key move ended: write every shown position, so the saved layout is what
        // you see (a tidied-for-display layout becomes the saved one on the first move).
        const byKey = Date.now() - lastArrow.current < 300;
        queueMicrotask(() =>
          editor()
            .getState()
            .edit((d) => {
              const wf = wfOf(d, wfId);
              if (wf) for (const n of next) setPosition(wf, n.id, n.position);
            }, byKey ? `${wfId}/nudge` : undefined),
        );
        return next.map((n) => (n.dragging ? { ...n, dragging: false } : n));
      });
    },
    [wfId],
  );

  const onEdgesChange = useCallback((changes: EdgeChange<WireEdge>[]) => {
    for (const c of changes) if (c.type === 'select' && c.selected) editor().getState().select({ kind: 'connection', id: c.id });
  }, []);

  const isValidConnection: IsValidConnection = useCallback(
    (c: RFConnection | Edge) => {
      const p = probeConnection(editor().getState().doc, wfId, c, kindFor(c));
      useWireReason.getState().set(p.ok ? null : p.reason);
      return p.ok;
    },
    [wfId],
  );

  const onConnect = useCallback(
    (c: RFConnection) => {
      const st = editor().getState();
      const p = probeConnection(st.doc, wfId, c, kindFor(c));
      useWireReason.getState().set(null);
      if (!p.ok) return st.toast(p.reason);
      let id = '';
      st.edit((d) => {
        id = addConnection(wfOf(d, wfId)!, p.conn);
      });
      st.select({ kind: 'connection', id });
      if (p.conn.kind === 'loop') st.toast('A loop: at most 3 tries.');
    },
    [wfId],
  );

  /** A wire let go of somewhere other than a port that accepts it. */
  const [connecting, setConnecting] = useState(false);
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, cs: FinalConnectionState) => {
      setConnecting(false);
      const reason = useWireReason.getState().reason;
      useWireReason.getState().set(null);
      if (cs.isValid || !cs.fromHandle || !cs.fromNode) return;
      const st = editor().getState();
      if (cs.toHandle) return st.toast(reason ?? 'These two ports cannot be connected.');
      const pt = 'changedTouches' in event ? event.changedTouches[0]! : event;
      const wf = wfOf(st.doc, wfId);
      if (!wf) return;
      const ports = workflowPorts(wf, st.doc.library);
      const handle = cs.fromHandle.id ?? '';
      const fromOut = handle.startsWith(OUT);
      const fromIn = handle.startsWith(IN);
      if (!fromOut && !fromIn) return st.toast('Order-only (After) wires join two blocks: drop it on a block.');
      const port = handle.slice(fromOut ? OUT.length : IN.length);
      const p = fromOut ? ports.get(cs.fromNode.id)?.outputs.find((x) => x.name === port) : ports.get(cs.fromNode.id)?.inputs.find((x) => x.name === port);
      const end: WireEnd = { step: cs.fromNode.id, port, ...(p?.artifact ? { artifact: p.artifact } : {}) };
      const onNode = (event.target as Element | null)?.closest?.('.react-flow__node')?.getAttribute('data-id');

      if (onNode && onNode !== cs.fromNode.id) {
        // Dropped on a block's body: use (or make) the port that matches.
        const d = structuredClone(st.doc);
        const dwf = wfOf(d, wfId)!;
        const s = dwf.steps.find((x) => x.id === onNode)!;
        const there = fromOut ? inputFor(dwf, s, end) : outputFor(d, dwf, s, end);
        if (!there) return st.toast(fromOut ? `"${s.name}" takes no input: a Trigger only starts a flow.` : `"${s.name}" gives nothing: an End only finishes a flow.`);
        const req = fromOut ? { source: end.step, sourceHandle: OUT + port, target: onNode, targetHandle: IN + there } : { source: onNode, sourceHandle: OUT + there, target: end.step, targetHandle: IN + port };
        const probe = probeConnection(d, wfId, req, 'handoff');
        if (!probe.ok) return st.toast(probe.reason);
        let id = '';
        st.edit((x) => {
          const w = wfOf(x, wfId)!;
          const t = w.steps.find((y) => y.id === onNode)!;
          if (fromOut) inputFor(w, t, end);
          else outputFor(x, w, t, end);
          id = addConnection(w, probe.conn);
        });
        st.select({ kind: 'connection', id });
        return;
      }
      if (onNode) return;
      // Dropped on empty canvas: quick-add a block there, wired and typed.
      const at = rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY });
      const place = fromOut ? { x: at.x, y: at.y - 20 } : { x: at.x - CARD_W, y: at.y - 20 };
      quickFromDrop({ x: pt.clientX + 8, y: pt.clientY + 8 }, place, fromOut ? { from: end } : { to: end });
    },
    [wfId, rf],
  );

  // Fit: the whole flow, centred, at most 1:1 and never under MIN_FIT.
  const fit = useCallback((first = false) => {
    const el = wrap.current;
    if (!el || !nodes.length) return;
    const xs = nodes.map((n) => n.position.x);
    const ys = nodes.map((n) => n.position.y);
    const ws = nodes.map((n) => n.position.x + (n.measured?.width ?? CARD_W));
    const hs = nodes.map((n) => n.position.y + (n.measured?.height ?? 60));
    const arounds = derived.edges.map((e) => e.data?.around).filter((v): v is number => v !== undefined);
    // Wires leave a block's right edge and come back round: their stubs count as part of the flow.
    const stub = derived.edges.some((e) => e.data?.around !== undefined) ? 40 : 12;
    const b = { x: Math.min(...xs) - stub, y: Math.min(...ys, ...arounds.map((v) => v - 14)), x2: Math.max(...ws) + stub, y2: Math.max(...hs, ...arounds.map((v) => v + 14)) };
    const pad = 24;
    const W = el.clientWidth - LEFT;
    const dh = el.querySelector<HTMLElement>('.fb-drawer')?.offsetHeight ?? 0;
    const H = el.clientHeight - TOP - (dh ? dh + 76 : BOTTOM);
    const whole = Math.max(MIN_FIT, Math.min(1, (W - pad * 2) / (b.x2 - b.x), (H - pad * 2) / (b.y2 - b.y)));
    // The first view stays readable: when the whole flow only fits small, start at the Trigger.
    const z = first ? Math.max(whole, READABLE) : whole;
    const fx = (W - (b.x2 - b.x) * z) / 2;
    const fy = (H - (b.y2 - b.y) * z) / 2;
    // Centred vertically even when it is a pan across: one row reads in the middle.
    const vp: Viewport = { zoom: z, x: LEFT + Math.max(pad, fx) - b.x * z, y: TOP + Math.max(pad, fy) - b.y * z };
    void rf.setViewport(vp, { duration: 0 });
  }, [nodes, derived.edges, rf]);

  // Fit once per workflow, after the first measurement.
  const fitted = useRef<string>('');
  const allMeasured = nodes.length > 0 && nodes.every((n) => n.measured?.width);
  useEffect(() => {
    if (allMeasured && fitted.current !== wfId) {
      fitted.current = wfId;
      fit(true);
    }
  }, [allMeasured, wfId, fit]);
  useEffect(() => {
    if (fitTick) fit();
  }, [fitTick]);
  // Opening the drawer keeps the flow in the space above it.
  const drawerSeen = useRef(drawer);
  useEffect(() => {
    if (drawerSeen.current === drawer) return;
    drawerSeen.current = drawer;
    fit();
  }, [drawer, fit]);

  // Tidy up (an explicit action, never on its own): one row, saved as the layout.
  useEffect(() => {
    if (!tidyTick) return;
    const st = editor().getState();
    st.edit((d) => {
      const wf = wfOf(d, wfId);
      if (!wf) return;
      const pos = tidy(wf, measured.current);
      wf.layout = { ...(wf.layout ?? {}), positions: pos };
    });
    st.toast('Tidied up', true);
    setTimeout(() => editor().getState().setUi({ fitTick: Date.now() }), 30);
  }, [tidyTick]);

  // Bring a block into view when asked (new block, Validate drawer, Outline): pan only when it
  // is not already visible, and keep the zoom readable.
  useEffect(() => {
    if (!focus) return;
    const run = () => {
      const n = rf.getNode(focus.step);
      if (!n) return;
      const w = n.measured?.width ?? CARD_W;
      const h = n.measured?.height ?? 60;
      if (view.inView(n.position, w, h)) return;
      void rf.setCenter(n.position.x + w / 2, n.position.y + h / 2 + (drawer ? 120 : 0), { zoom: Math.max(rf.getZoom(), 0.85), duration: 250 });
    };
    requestAnimationFrame(run);
  }, [focus?.n]);

  // The inspector slides in over the right of the canvas: a selected block it would cover pans
  // into the part that shows (the panel never reflows the canvas).
  const beforePan = useRef<Viewport | null>(null);
  useEffect(() => {
    if (!selection) {
      // Closing the inspector puts the view back where it was before it panned.
      if (beforePan.current) void rf.setViewport(beforePan.current, { duration: 200 });
      beforePan.current = null;
      return;
    }
    const run = () => {
      const el = wrap.current;
      const dock = el?.parentElement?.querySelector<HTMLElement>('.fb-idock');
      // A wire pans by the middle of its two ends.
      const c = selection.kind === 'connection' ? rf.getEdge(selection.id) : undefined;
      const ends = c ? [rf.getNode(c.source), rf.getNode(c.target)] : [];
      const n =
        selection.kind === 'step'
          ? rf.getNode(selection.id)
          : ends[0] && ends[1]
            ? { position: { x: (ends[0].position.x + ends[1].position.x + CARD_W) / 2 - 20, y: ends[0].position.y }, measured: { width: 40 } }
            : undefined;
      if (!el || !dock || !n) return;
      const r = el.getBoundingClientRect();
      // Layout box, not the sliding one: the panel may still be moving in.
      const edge = r.left + dock.offsetLeft - 24;
      const a = rf.flowToScreenPosition(n.position);
      const w = (n.measured?.width ?? CARD_W) * rf.getZoom();
      if (a.x + w <= edge || dock.offsetTop > r.height / 2) return;
      const dx = Math.min(a.x + w - edge, a.x - r.left - LEFT);
      if (dx <= 0) return;
      const vp = rf.getViewport();
      beforePan.current ??= vp;
      void rf.setViewport({ ...vp, x: vp.x - dx }, { duration: 200 });
    };
    requestAnimationFrame(() => requestAnimationFrame(run));
  }, [selection]);

  // Far view: below FAR zoom, cards show kind and name only; at NEAR and up, every port's name.
  const [far, setFar] = useState(false);
  const [near, setNear] = useState(false);

  // The same count, in the same words, as the header uses everywhere else (the whole project).
  const errs = errorsOf(diags).length;
  const warns = warningsOf(diags).length;
  const [keysOpen, setKeysOpen] = useState(false);
  const minimap = useLayout((s) => s.minimap);

  return (
    <div
      className={`fb-canvas${far ? ' is-far' : ''}${near ? ' is-near' : ''}${connecting ? ' is-connecting' : ''}${editing ? ' is-editing' : ' is-locked'}`}
      data-mode={editing ? 'draft' : 'view'}
      ref={wrap}
      onMouseMove={(e) => (view.pointer = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }))}
    >
      <WireMarkers />
      <RoutesContext.Provider value={routes}>
      <ReactFlow<BlockNodeT, WireEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(e, n) => {
          if (openChipAt(e)) return;
          editor().getState().select({ kind: 'step', id: n.id });
        }}
        onEdgeClick={(e, ed) => {
          if (openChipAt(e)) return;
          editor().getState().select({ kind: 'connection', id: ed.id });
        }}
        onPaneClick={() => {
          editor().getState().select(null);
          if (useCanvasUi.getState().peek) useCanvasUi.getState().setPeek(null);
        }}
        onNodeDoubleClick={(_, n) => {
          if (n.data.step.kind === 'workflow' && wfOf(editor().getState().doc, n.data.step.workflow)) enterWorkflow(n.data.step.workflow, trail);
        }}
        onNodeContextMenu={(e, n) => {
          editor().getState().select({ kind: 'step', id: n.id });
          openMenuAt(e, { kind: 'step', id: n.id });
        }}
        onEdgeMouseEnter={(_, ed) => hoverWire(ed.id)}
        onEdgeMouseLeave={() => hoverWire(null)}
        onEdgeContextMenu={(e, ed) => {
          editor().getState().select({ kind: 'connection', id: ed.id });
          openMenuAt(e, { kind: 'connection', id: ed.id });
        }}
        onPaneContextMenu={(e) => {
          view.pointer = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          openMenuAt(e, { kind: 'pane' });
        }}
        onMove={(event, vp) => {
          const f = vp.zoom < FAR;
          if (f !== far) setFar(f);
          if (vp.zoom >= NEAR !== near) setNear(vp.zoom >= NEAR);
          // A pan you make closes the menu; the canvas panning to a selection does not (a
          // right-click selects, and the selection may pan clear of the inspector).
          if (event && useCanvasUi.getState().menu) useCanvasUi.getState().openMenu(null);
          if (event) beforePan.current = null; // you moved the view: closing keeps yours
        }}
        onConnectStart={() => setConnecting(true)}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        isValidConnection={isValidConnection}
        connectionLineComponent={ConnectionLine}
        connectionRadius={24}
        deleteKeyCode={null}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        nodesDraggable={editing}
        nodesConnectable={editing}
        nodesFocusable
        edgesFocusable
        ariaLabelConfig={ARIA}
        minZoom={0.2}
        maxZoom={1.6}
        nodeOrigin={[0, 0]}
        proOptions={{ hideAttribution: true }}
        onlyRenderVisibleElements={false}
        fitView={false}
        zoomOnDoubleClick={false}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1.2} color="var(--canvas-dot)" />
        {minimap ? <MiniMap pannable zoomable className="fb-minimap" ariaLabel="Minimap" nodeBorderRadius={8} bgColor="var(--bg-raised)" nodeColor="var(--line-strong)" nodeStrokeColor="var(--block-edge)" maskColor="var(--bg-hover)" maskStrokeColor="var(--fg-2)" /> : null}
      </ReactFlow>
      </RoutesContext.Provider>

      <ToolRail />
      <div className="fb-cbar is-bottom">
        <CanvasToolbar fit={() => fit()} keysOpen={keysOpen} setKeysOpen={setKeysOpen} />
        <button type="button" className={`fb-probs${drawer ? ' is-on' : ''}`} onClick={() => editor().getState().setUi({ drawer: !drawer })} aria-expanded={drawer} data-status={errs ? 'errors' : warns ? 'warnings' : 'ok'}>
          <Icon name={errs ? 'error' : warns ? 'warn' : 'check'} size={14} className={errs ? 'st-err' : warns ? 'st-warn' : 'st-ok'} />
          {statusWords(errs, warns)}
        </button>
      </div>
      {keysOpen ? (
        <div className="fb-keys" role="dialog" aria-label="Canvas keys">
          <dl>
            {CANVAS_KEYS.map(([k, w]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{w}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {drawer ? <ValidateDrawer /> : null}
      <QuickAdd />
      <ContextMenu />
    </div>
  );
}

/** "2 errors · 1 warning", "1 warning", or "No errors" (the header's words, ui/stateWords). */
function statusWords(errors: number, warnings: number): string {
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const parts = [errors ? n(errors, 'error') : '', warnings ? n(warnings, 'warning') : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No errors';
}

/** One icon button of the floating chrome. */
function Tool({ icon, label, onClick, on, text, ...rest }: { icon: IconName; label: string; onClick: () => void; on?: boolean; text?: string } & Record<`data-${string}`, string>) {
  return (
    <button type="button" className={`x-tool${on ? ' is-on' : ''}`} aria-label={label} title={label} onClick={onClick} {...(on !== undefined ? { 'aria-pressed': on } : {})} {...rest}>
      <Icon name={icon} size={16} />
      {text ? <span className="sr">{text}</span> : null}
    </button>
  );
}

/** The one tool rail (top left): add a block, and the keyboard Outline. */
function ToolRail() {
  const left = useLayout((s) => s.left);
  const sel = useEditor((s) => s.ui.selection);
  return (
    <div className="fb-lrail" role="toolbar" aria-label="Blocks and outline" aria-orientation="vertical">
      <Tool icon="add" label="Add a block" data-tab="blocks" onClick={() => editThen(() => quickAfter(sel?.kind === 'step' ? sel.id : undefined, railAnchor()))} />
      <Tool icon="outline" label="Outline" data-tab="outline" on={left === 'outline'} onClick={() => layoutStore.getState().openLeft(left === 'outline' ? null : 'outline')} />
    </div>
  );
}

/** Where the rail's quick-add opens: beside the rail's "+". */
function railAnchor(): { x: number; y: number } | undefined {
  const r = document.querySelector('.fb-lrail [data-tab="blocks"]')?.getBoundingClientRect();
  return r ? { x: r.right + 8, y: r.top } : undefined;
}

/** The zoom bar: − % + fit, and ⋯ for the minimap, Tidy up and the keys. */
function CanvasToolbar({ fit, keysOpen, setKeysOpen }: { fit: () => void; keysOpen: boolean; setKeysOpen: (v: boolean) => void }) {
  const rf = useReactFlow();
  const { zoom } = useViewport();
  const minimap = useLayout((s) => s.minimap);
  const [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')?.focus();
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setMore(false);
    window.addEventListener('mousedown', away, true);
    return () => window.removeEventListener('mousedown', away, true);
  }, [more]);
  const item = (label: string, run: () => void, checked?: boolean) => (
    <button
      type="button"
      className="x-it"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      {...(checked !== undefined ? { 'aria-checked': checked } : {})}
      onClick={() => {
        setMore(false);
        run();
      }}
    >
      <span className="x-l">
        <span className="x-check" aria-hidden>
          {checked ? <Icon name="check" size={14} /> : null}
        </span>
        {label}
      </span>
    </button>
  );
  return (
    <div className="fb-ctools" role="toolbar" aria-label="Zoom" ref={box}>
      <Tool icon="zoomOut" label="Zoom out" onClick={() => void rf.zoomOut({ duration: 150 })} />
      <button type="button" className="x-zoom" title="Zoom to 100%" aria-label={`Zoom ${Math.round(zoom * 100)}%: set to 100%`} onClick={() => void rf.zoomTo(1, { duration: 150 })}>
        {Math.round(zoom * 100)}%
      </button>
      <Tool icon="zoomIn" label="Zoom in" onClick={() => void rf.zoomIn({ duration: 150 })} />
      <Tool icon="fit" label="Fit the workflow in view" text="Fit" onClick={fit} />
      <Tool icon="more" label="More" on={more || keysOpen} onClick={() => (keysOpen ? setKeysOpen(false) : setMore(!more))} />
      {more ? (
        <div
          className="fb-cmenu x-more"
          role="menu"
          aria-label="Canvas"
          onKeyDown={(e) => {
            const all = [...(box.current?.querySelectorAll<HTMLElement>('.x-more [role^="menuitem"]') ?? [])];
            const i = all.indexOf(document.activeElement as HTMLElement);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              setMore(false);
            }
          }}
        >
          <div className="x-grp" role="group">
            {item('Minimap', () => layoutStore.getState().setMinimap(!minimap), minimap)}
            {item('Tidy up', () => editThen(() => editor().getState().setUi({ tidyTick: Date.now() })))}
            {item('Keys', () => setKeysOpen(true))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export { WireGlyph } from './WireGlyph';

// Edits made before the canvas first mounts (a workflow added on Home) are watched too.
setTimeout(watchEdits, 0);
