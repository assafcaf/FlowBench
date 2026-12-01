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
import { statusWords } from '../ui/stateWords';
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
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import './canvas.css';
import type { Slug } from '@flowbench/schema';
import { workflowPorts } from '@flowbench/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { publishShown } from '../store/watch';
import { addConnection, inputFor, outputFor, setPosition, wfOf, type WireEnd } from '../store/ops';
import { useDiagnostics, errorsOf, warningsOf } from '../validate/diagnostics';
import { ValidateDrawer } from '../validate/ValidateDrawer';
import { enterWorkflow } from './actions';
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
import { useLayout } from '../shell/layout';
import { useWireReason } from './wireReason';
import { CanvasToolbar, MoreRight, ToolRail } from './CanvasToolbar';
import { useArrowNudge } from './useArrowNudge';
import { FAR, READ, useFitView } from './useFitView';

const nodeTypes = { block: BlockNode };
const edgeTypes = { wire: Wire };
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
  const tidyTick = useEditor((s) => s.ui.tidyTick);
  const editing = useEditor((s) => !!s.draft);
  const diags = useDiagnostics();
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const trail = useTrail();
  useCanvasKeys();

  const derived = useMemo(() => buildFlow(doc, wfId, diags), [doc, wfId, diags]);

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
      if (!a || !b || !e.data || e.data.vertical) continue; // a vertical After is a straight link
      const label = labelSize(e.data);
      const loop = e.data.kind === 'loop';
      wires.push({ id: e.id, sx: a.x, sy: a.y, tx: b.x, ty: b.y, lane: e.data.lane, ...(e.data.around !== undefined ? { around: e.data.around } : {}), ...(label ? { label } : {}), ...(loop ? { loop, first: true } : {}) });
    }
    return routeWires(wires, boxes);
  }, [nodes, derived.edges, rf]);

  // What the canvas shows, for actions that place blocks among them.
  view.wf = wfId;
  view.positions = Object.fromEntries(nodes.map((n) => [n.id, n.position]));
  publishShown(wfId, view.positions, layoutOverlaps);
  view.sizes = new Map(nodes.map((n) => [n.id, { width: n.measured?.width ?? CARD_W, height: n.measured?.height ?? 120 }]));
  view.toScreen = (p) => rf.flowToScreenPosition(p);
  view.centre = () => {
    const r = wrap.current?.getBoundingClientRect();
    return r ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 };
  };
  view.inView = (p, w, h) => {
    const c = clearArea();
    if (!c) return true;
    const a = rf.flowToScreenPosition(p);
    const b = rf.flowToScreenPosition({ x: p.x + w, y: p.y + h });
    return a.x >= c.left && a.y >= c.top && b.x <= c.right && b.y <= c.bottom;
  };

  const { clearArea, reveal, fit, beforePan } = useFitView(wrap, nodes, derived.edges, wfId);

  const lastArrow = useArrowNudge();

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

  // Far view: below FAR zoom, cards show kind and name only; at NEAR and up, every port's name.
  const [far, setFar] = useState(false);
  const [read, setRead] = useState(false);

  // The same count, in the same words, as the header uses everywhere else (the whole project).
  const errs = errorsOf(diags).length;
  const warns = warningsOf(diags).length;
  const [keysOpen, setKeysOpen] = useState(false);
  const minimap = useLayout((s) => s.minimap);

  return (
    <div
      className={`fb-canvas${far ? ' is-far' : ''}${read ? ' is-read' : ''}${connecting ? ' is-connecting' : ''}${editing ? ' is-editing' : ' is-locked'}`}
      data-mode={editing ? 'draft' : 'view'}
      ref={wrap}
      onMouseMove={(e) => (view.pointer = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }))}
      onFocusCapture={(e) => {
        // Keyboard focus on a block shows it whole, clear of the panels (WCAG 2.4.11).
        const id = (e.target as HTMLElement).classList?.contains('react-flow__node') ? (e.target as HTMLElement).dataset.id : undefined;
        const n = id ? rf.getNode(id) : undefined;
        if (n) reveal(n.position, n.measured?.width ?? CARD_W, n.measured?.height ?? 60, 150);
      }}
    >
      <WireMarkers />
      <ToolRail />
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
          if (vp.zoom >= READ - 0.005 !== read) setRead(vp.zoom >= READ - 0.005);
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
        edgesFocusable={false}
        autoPanOnNodeFocus={false}
        selectNodesOnDrag={false}
        nodeDragThreshold={4}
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

      <MoreRight clear={clearArea} />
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

export { WireGlyph } from './WireGlyph';
