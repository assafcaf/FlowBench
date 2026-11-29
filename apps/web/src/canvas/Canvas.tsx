/**
 * The workflow canvas (docs/03 §3.2), a construction tool (expert review 2026-11-29, canvas
 * F1–F3/F6, a11y F2/F7):
 * - a wire dropped on empty canvas opens the quick-add; dropped on a block body it picks or
 *   makes the matching input port; a refused wire always says why;
 * - a click selects (chips included); Ctrl/⌘-click on a chip opens its entity;
 * - React Flow's selection IS `ui.selection` (Enter on a focused block shows it in the
 *   inspector, Delete acts on the focused one);
 * - Fit shows the whole flow; a long chain is laid out in rows so it fits readable.
 * Nodes and edges are derived from the doc each render; positions land in `workflow.layout`
 * when a drag or a key move ends.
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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { addConnection, inputFor, outputFor, setPosition, wfOf, type WireEnd } from '../store/ops';
import { editThen } from '../ui/editGate';
import { useDiagnostics, errorsOf, warningsOf } from '../validate/diagnostics';
import { ValidateDrawer } from '../validate/ValidateDrawer';
import { enterWorkflow, MOD } from './actions';
import { useTrail } from '../shell/WorkflowNav';
import { BlockNode } from './BlockNode';
import { ConnectionLine } from './ConnectionLine';
import { ContextMenu, openMenuAt } from './ContextMenu';
import { IN, OUT, kindFor, probeConnection } from './connect';
import { buildFlow, type BlockNode as BlockNodeT, type WireEdge } from './derive';
import { CANVAS_KEYS, useCanvasKeys } from './keys';
import { CARD_W, tidy, type Frame, type Size } from './layout';
import { QuickAdd, quickFromDrop } from './QuickAdd';
import { openChipAt } from './RefChip';
import { useCanvasUi, view } from './ui';
import { labelSize, RoutesContext, Wire, WireMarkers } from './Wire';
import { routeWires, type WireIn } from './route';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { layoutStore, useLayout } from '../shell/layout';
import { useVersions } from '../store/versions';
import { useWireReason } from './wireReason';

const nodeTypes = { block: BlockNode };
const edgeTypes = { wire: Wire };
/** Fit never goes below this; past it the cards switch to their far view (name and kind). */
const MIN_FIT = 0.4;
/** Below this zoom the cards drop chips and port names, which would be under 9 px. */
const FAR = 0.62;
/** Room the floating bars take at the top and bottom of the canvas, and the left rail. */
const TOP = 60;
const BOTTOM = 60;
const LEFT = 60;
/** The first view of a workflow keeps card text at 12 px or more; Fit shows it all. */
const READABLE = 0.92;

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

  // The frame a laid-out-for-display workflow wraps to: measured when a workflow opens and on
  // Tidy up, not on every resize (opening a panel must not reshuffle the blocks).
  const [frame, setFrame] = useState<Frame | undefined>();
  const measureFrame = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    setFrame({ width: Math.max(320, el.clientWidth - LEFT - 48), height: Math.max(240, el.clientHeight - TOP - BOTTOM - 24) });
  }, []);
  useLayoutEffect(measureFrame, [wfId, measureFrame]);

  const derived = useMemo(() => buildFlow(doc, wfId, diags, frame), [doc, wfId, diags, frame]);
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
    const boxes = nodes.map((n) => ({ x: n.position.x, y: n.position.y, w: n.measured?.width ?? CARD_W, h: n.measured?.height ?? 120 }));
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
      if (!a || !b || !e.data) continue;
      const label = labelSize(e.data);
      wires.push({ id: e.id, sx: a.x, sy: a.y, tx: b.x, ty: b.y, lane: e.data.lane, ...(e.data.around !== undefined ? { around: e.data.around } : {}), ...(label ? { label } : {}), ...(e.data.kind === 'loop' ? { first: true } : {}) });
    }
    return routeWires(wires, boxes);
  }, [nodes, derived.edges, rf]);

  // What the canvas shows, for actions that place blocks among them.
  view.wf = wfId;
  view.positions = Object.fromEntries(nodes.map((n) => [n.id, n.position]));
  view.sizes = new Map(nodes.map((n) => [n.id, { width: n.measured?.width ?? CARD_W, height: n.measured?.height ?? 120 }]));
  view.frame = frame;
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
      if (p.conn.kind === 'loop') st.toast('Drawn back from a decision, so it is a loop: at most 3 tries.');
    },
    [wfId],
  );

  /** A wire let go of somewhere other than a port that accepts it. */
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, cs: FinalConnectionState) => {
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
      const place = fromOut ? { x: at.x, y: at.y - 40 } : { x: at.x - CARD_W, y: at.y - 40 };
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
    const hs = nodes.map((n) => n.position.y + (n.measured?.height ?? 120));
    const arounds = derived.edges.map((e) => e.data?.around).filter((v): v is number => v !== undefined);
    // Wires leave a block's right edge and come back round: their stubs count as part of the flow.
    const stub = derived.edges.some((e) => e.data?.around !== undefined) ? 40 : 12;
    const b = { x: Math.min(...xs) - stub, y: Math.min(...ys, ...arounds.map((v) => v - 14)), x2: Math.max(...ws) + stub, y2: Math.max(...hs, ...arounds.map((v) => v + 14)) };
    const pad = 24;
    const W = el.clientWidth - LEFT;
    const dh = el.querySelector<HTMLElement>('.fb-drawer')?.offsetHeight ?? 0;
    const H = el.clientHeight - TOP - (dh ? dh + 48 : BOTTOM);
    const whole = Math.max(MIN_FIT, Math.min(1, (W - pad * 2) / (b.x2 - b.x), (H - pad * 2) / (b.y2 - b.y)));
    // The first view stays readable: when the whole flow only fits small, start at the Trigger.
    const z = first ? Math.max(whole, READABLE) : whole;
    const fx = (W - (b.x2 - b.x) * z) / 2;
    const fy = (H - (b.y2 - b.y) * z) / 2;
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

  // Tidy up: re-measure the frame and lay out with measured sizes, saved as the layout.
  useEffect(() => {
    if (!tidyTick) return;
    const el = wrap.current;
    const fr = el ? { width: Math.max(320, el.clientWidth - LEFT - 48), height: Math.max(240, el.clientHeight - TOP - BOTTOM - 24) } : frame;
    const st = editor().getState();
    st.edit((d) => {
      const wf = wfOf(d, wfId);
      if (!wf) return;
      const pos = tidy(wf, measured.current, fr);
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
      const h = n.measured?.height ?? 120;
      if (view.inView(n.position, w, h)) return;
      void rf.setCenter(n.position.x + w / 2, n.position.y + h / 2 + (drawer ? 120 : 0), { zoom: Math.max(rf.getZoom(), 0.85), duration: 250 });
    };
    requestAnimationFrame(run);
  }, [focus?.n]);

  // The inspector slides in over the right of the canvas: a selected block it would cover pans
  // into the part that shows (the panel never reflows the canvas).
  useEffect(() => {
    if (selection?.kind !== 'step') return;
    const run = () => {
      const el = wrap.current;
      const dock = el?.parentElement?.querySelector<HTMLElement>('.fb-idock');
      const n = rf.getNode(selection.id);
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
      void rf.setViewport({ ...vp, x: vp.x - dx }, { duration: 200 });
    };
    requestAnimationFrame(() => requestAnimationFrame(run));
  }, [selection]);

  // Far view: below FAR zoom, cards show kind and name only.
  const [far, setFar] = useState(false);

  const wf = wfOf(doc, wfId);
  const errs = errorsOf(diags).filter((d) => d.at.workflow === wfId).length;
  const warns = warningsOf(diags).filter((d) => d.at.workflow === wfId).length;
  const [keysOpen, setKeysOpen] = useState(false);
  const minimap = useLayout((s) => s.minimap);

  return (
    <div
      className={`fb-canvas${far ? ' is-far' : ''}${editing ? ' is-editing' : ' is-locked'}`}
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
        onEdgeContextMenu={(e, ed) => {
          editor().getState().select({ kind: 'connection', id: ed.id });
          openMenuAt(e, { kind: 'connection', id: ed.id });
        }}
        onPaneContextMenu={(e) => {
          view.pointer = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          openMenuAt(e, { kind: 'pane' });
        }}
        onMove={(_, vp) => {
          const f = vp.zoom < FAR;
          if (f !== far) setFar(f);
          if (useCanvasUi.getState().menu) useCanvasUi.getState().openMenu(null);
        }}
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

      <WorkflowCard />
      <ModeBadge editing={editing} />

      <div className="fb-cbar is-bottom">
        <CanvasToolbar editing={editing} fit={() => fit()} keysOpen={keysOpen} setKeysOpen={setKeysOpen} />
        <span className="x-count">
          {wf?.steps.length ?? 0} blocks · {wf?.connections.length ?? 0} connections
        </span>
        <button type="button" className={`fb-probs${drawer ? ' is-on' : ''}`} onClick={() => editor().getState().setUi({ drawer: !drawer })} aria-expanded={drawer}>
          {errs ? (
            <span className="st-err">
              <Icon name="error" size={14} /> {errs} error{errs > 1 ? 's' : ''}
            </span>
          ) : (
            <span className="st-ok">
              <Icon name="check" size={14} /> No errors
            </span>
          )}
          {warns ? (
            <span className="st-warn">
              <Icon name="warn" size={14} /> {warns} warning{warns > 1 ? 's' : ''}
            </span>
          ) : null}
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
          <p>Drag from a port to connect; let go on empty canvas to add a block there. {MOD}-click a chip to open what it names.</p>
        </div>
      ) : null}

      {drawer ? <ValidateDrawer /> : null}
      <QuickAdd />
      <ContextMenu />
    </div>
  );
}

/** One icon button of the floating toolbar. */
function Tool({ icon, label, onClick, on, disabled, text }: { icon: IconName; label: string; onClick: () => void; on?: boolean; disabled?: boolean; text?: string }) {
  return (
    <button type="button" className={`x-tool${on ? ' is-on' : ''}`} aria-label={label} title={label} onClick={onClick} disabled={disabled} {...(on !== undefined ? { 'aria-pressed': on } : {})}>
      <Icon name={icon} size={16} />
      {text ? <span className="sr">{text}</span> : null}
    </button>
  );
}

/** The floating canvas toolbar: zoom, fit, tidy, undo/redo while editing, minimap, keys. */
function CanvasToolbar({ editing, fit, keysOpen, setKeysOpen }: { editing: boolean; fit: () => void; keysOpen: boolean; setKeysOpen: (v: boolean) => void }) {
  const rf = useReactFlow();
  const { zoom } = useViewport();
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const minimap = useLayout((s) => s.minimap);
  return (
    <div className="fb-ctools" role="toolbar" aria-label="Canvas">
      <Tool icon="zoomOut" label="Zoom out" onClick={() => void rf.zoomOut({ duration: 150 })} />
      <button type="button" className="x-zoom" title="Zoom to 100%" aria-label={`Zoom ${Math.round(zoom * 100)}%: set to 100%`} onClick={() => void rf.zoomTo(1, { duration: 150 })}>
        {Math.round(zoom * 100)}%
      </button>
      <Tool icon="zoomIn" label="Zoom in" onClick={() => void rf.zoomIn({ duration: 150 })} />
      <Tool icon="fit" label="Fit the workflow in view (⇧1)" text="Fit" onClick={fit} />
      <span className="x-sep" aria-hidden />
      <Tool icon="tidy" label="Tidy up: lay the blocks out in rows that fit" onClick={() => editThen(() => editor().getState().setUi({ tidyTick: Date.now() }))} />
      {editing ? (
        <>
          <Tool icon="undo" label={`Undo the last change (${MOD}Z)`} disabled={!canUndo} onClick={() => editor().getState().undo()} />
          <Tool icon="redo" label={`Redo (${MOD}⇧Z)`} disabled={!canRedo} onClick={() => editor().getState().redo()} />
        </>
      ) : null}
      <span className="x-sep" aria-hidden />
      <Tool icon="minimap" label={minimap ? 'Hide the minimap' : 'Show the minimap'} on={minimap} onClick={() => layoutStore.getState().setMinimap(!minimap)} />
      <Tool icon="keys" label="Canvas keys" on={keysOpen} onClick={() => setKeysOpen(!keysOpen)} />
    </div>
  );
}

/** Editing vs view-only, felt on the canvas edge: a frame and a badge. */
function ModeBadge({ editing }: { editing: boolean }) {
  const v = useVersions()[0]?.n ?? 1;
  return editing ? (
    <div className="fb-mode is-draft" role="status">
      <Icon name="edit" size={14} />
      Draft · saves as v{v + 1}
    </div>
  ) : (
    <div className="fb-mode is-view" role="status">
      View only · v{v}
      <button type="button" onClick={() => editThen()} title="Open a draft of the whole project; nothing is saved until Save version">
        <Icon name="edit" size={14} /> Edit
      </button>
    </div>
  );
}

/** The workflow's own details, folded into a small card; the inspector shows them in full. */
function WorkflowCard() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const details = useLayout((s) => s.details);
  const wf = wfOf(doc, wfId);
  if (!wf) return null;
  const trig = wf.steps.find((s) => s.kind === 'trigger');
  const sub = wf.id !== doc.root && !(trig && trig.kind === 'trigger' && trig.on !== 'called');
  const how = trig && trig.kind === 'trigger' && trig.on !== 'called' ? `/${trig.command ?? trig.id}` : sub ? 'Runs as a block' : undefined;
  const open = details && !sel;
  return (
    <button
      type="button"
      className={`fb-wfcard${open ? ' is-on' : ''}`}
      aria-expanded={open}
      title={open ? 'Hide the workflow details' : 'Show the workflow details: name, description, what it holds'}
      onClick={() => {
        if (sel) editor().getState().select(null);
        layoutStore.getState().setDetails(!open);
      }}
    >
      <TypeIcon kind={{ entity: 'workflow' }} size={16} />
      <span className="x-t">
        <span className="x-k">
          {sub ? 'Sub-workflow' : 'Workflow'}
          {how ? <span className={`x-how${how.startsWith('/') ? ' is-cmd' : ''}`}>{how}</span> : null}
        </span>
        {wf.description ? <span className="x-d">{wf.description}</span> : null}
      </span>
      <Icon name="caret" size={12} className="x-caret" />
    </button>
  );
}

export { WireGlyph } from './WireGlyph';
