/**
 * The workflow canvas (docs/03 §3.2). Nodes and edges are derived from the doc each render; the
 * only local state is React Flow's measurements and in-flight drag positions. Positions land
 * in `workflow.layout` when a drag ends (one undo step).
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
  type IsValidConnection,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import type { Slug } from '@flowbench/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { addConnection, setPosition, trailTo, wfOf } from '../store/ops';
import { workflowHref } from '../store/route';
import { Button, Segmented } from '../ui/controls';
import { WIRE } from '../ui/types';
import { useDiagnostics, errorsOf, warningsOf } from '../validate/diagnostics';
import { ValidateDrawer } from '../validate/ValidateDrawer';
import { deleteSelection, enterWorkflow } from './actions';
import { useTrail } from '../shell/WorkflowNav';
import { monogram, trailFor } from '../shell/wfTree';
import { BlockNode } from './BlockNode';
import { ConnectionLine } from './ConnectionLine';
import { probeConnection } from './connect';
import { buildFlow, type BlockNode as BlockNodeT } from './derive';
import { CARD_W, tidy, type Size } from './layout';
import { Wire, WireMarkers } from './Wire';
import { useWireReason } from './wireReason';

const nodeTypes = { block: BlockNode };
const edgeTypes = { wire: Wire };
/** Below this the 12 px canvas text stops being readable: start from the left instead. */
const MIN_FIT = 0.75;

export function CanvasScreen() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}

function CanvasInner() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const selection = useEditor((s) => s.ui.selection);
  const drawKind = useEditor((s) => s.ui.drawKind);
  const drawer = useEditor((s) => s.ui.drawer);
  const focus = useEditor((s) => s.ui.focus);
  const tidyTick = useEditor((s) => s.ui.tidyTick);
  const fitTick = useEditor((s) => s.ui.fitTick);
  const diags = useDiagnostics();
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);

  const derived = useMemo(() => buildFlow(doc, wfId, diags), [doc, wfId, diags]);
  const [nodes, setNodes] = useState<BlockNodeT[]>([]);
  const measured = useRef(new Map<Slug, Size>());

  // Merge derived nodes with React Flow's measurements and the store's selection.
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return derived.nodes.map((n) => {
        const o = old.get(n.id);
        return { ...n, ...(o?.measured ? { measured: o.measured } : {}), ...(o?.dragging ? { position: o.position, dragging: true } : {}), selected: selection?.kind === 'step' && selection.id === n.id };
      });
    });
  }, [derived.nodes, selection]);

  const edges = useMemo(
    () => derived.edges.map((e) => ({ ...e, selected: selection?.kind === 'connection' && selection.id === e.id })),
    [derived.edges, selection],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<BlockNodeT>[]) => {
      const done: Array<{ id: string; x: number; y: number }> = [];
      for (const c of changes) {
        if (c.type === 'position' && c.dragging === false && c.position) done.push({ id: c.id, ...c.position });
        if (c.type === 'dimensions' && c.dimensions) measured.current.set(c.id, { width: c.dimensions.width, height: c.dimensions.height });
      }
      const keep = changes.filter((c) => c.type !== 'select' && c.type !== 'remove');
      setNodes((ns) => {
        const next = applyNodeChanges(keep, ns);
        if (!done.length) return next;
        // a drag ended: commit every moved node (multi-drag) once
        // A drag ended: write every shown position, so the saved layout is what you see
        // (a tidied-for-display layout becomes the saved one on the first move).
        queueMicrotask(() =>
          editor()
            .getState()
            .edit((d) => {
              const wf = wfOf(d, wfId);
              if (wf) for (const n of next) setPosition(wf, n.id, n.position);
            }),
        );
        return next.map((n) => (n.dragging ? { ...n, dragging: false } : n));
      });
    },
    [wfId],
  );

  const isValidConnection: IsValidConnection = useCallback(
    (c: RFConnection | Edge) => {
      const p = probeConnection(editor().getState().doc, wfId, c, editor().getState().ui.drawKind);
      useWireReason.getState().set(p.ok ? null : p.reason);
      return p.ok;
    },
    [wfId],
  );

  const onConnect = useCallback(
    (c: RFConnection) => {
      const st = editor().getState();
      const p = probeConnection(st.doc, wfId, c, st.ui.drawKind);
      useWireReason.getState().set(null);
      if (!p.ok) return st.toast(p.reason);
      let id = '';
      st.edit((d) => {
        id = addConnection(wfOf(d, wfId)!, p.conn);
      });
      st.select({ kind: 'connection', id });
      if (p.conn.kind === 'loop') st.toast('Drawn back from a decision, so it is a loop: at most 3 tries. Change it in the inspector.');
    },
    [wfId],
  );

  // Fit: whole flow when it stays readable, else start at the left at MIN_FIT.
  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el || !nodes.length) return;
    const xs = nodes.map((n) => n.position.x);
    const ys = nodes.map((n) => n.position.y);
    const ws = nodes.map((n) => n.position.x + (n.measured?.width ?? CARD_W));
    const hs = nodes.map((n) => n.position.y + (n.measured?.height ?? 120));
    const arounds = derived.edges.map((e) => e.data?.around).filter((v): v is number => v !== undefined);
    const b = { x: Math.min(...xs), y: Math.min(...ys, ...arounds.map((v) => v - 14)), x2: Math.max(...ws), y2: Math.max(...hs, ...arounds.map((v) => v + 14)) };
    const pad = 24;
    const W = el.clientWidth;
    const dh = el.querySelector<HTMLElement>('.fb-drawer')?.offsetHeight ?? 0;
    const H = el.clientHeight - (dh ? dh + 48 : 0) - 40;
    const z = Math.min(1, (W - pad * 2) / (b.x2 - b.x), (H - pad * 2) / (b.y2 - b.y));
    const zoom = Math.max(MIN_FIT, z);
    const vp: Viewport =
      z >= MIN_FIT
        ? { zoom, x: (W - (b.x2 - b.x) * zoom) / 2 - b.x * zoom, y: 40 + (H - (b.y2 - b.y) * zoom) / 2 - b.y * zoom }
        : { zoom, x: pad - b.x * zoom, y: 40 + Math.max(pad, (H - (b.y2 - b.y) * zoom) / 2) - b.y * zoom };
    void rf.setViewport(vp, { duration: 0 });
  }, [nodes, derived.edges, rf, drawer]);

  // Fit once per workflow, after the first measurement.
  const fitted = useRef<string>('');
  const allMeasured = nodes.length > 0 && nodes.every((n) => n.measured?.width);
  useEffect(() => {
    if (allMeasured && fitted.current !== wfId) {
      fitted.current = wfId;
      fit();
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

  // Tidy up with measured sizes.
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

  // Centre a block when asked (Validate drawer, Outline, chips).
  useEffect(() => {
    if (!focus) return;
    const n = nodes.find((x) => x.id === focus.step);
    if (!n) return;
    const z = Math.max(rf.getZoom(), 0.9);
    void rf.setCenter(n.position.x + (n.measured?.width ?? CARD_W) / 2, n.position.y + (n.measured?.height ?? 100) / 2 + (drawer ? 120 : 0), { zoom: z, duration: 250 });
  }, [focus?.n]);

  const wf = wfOf(doc, wfId);
  const editing = useEditor((s) => !!s.draft);
  const trail = useTrail();
  const errs = errorsOf(diags).filter((d) => d.at.workflow === wfId).length;
  const warns = warningsOf(diags).filter((d) => d.at.workflow === wfId).length;

  return (
    <div className={`fb-canvas draw-${drawKind}`} ref={wrap}>
      <WireMarkers />
      <ReactFlow<BlockNodeT>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, n) => editor().getState().select({ kind: 'step', id: n.id })}
        onEdgeClick={(_, e) => editor().getState().select({ kind: 'connection', id: e.id })}
        onPaneClick={() => editor().getState().select(null)}
        onNodeDoubleClick={(_, n) => {
          if (n.data.step.kind === 'workflow' && wfOf(editor().getState().doc, n.data.step.workflow)) enterWorkflow(n.data.step.workflow, trail);
        }}
        onConnect={onConnect}
        onConnectEnd={() => useWireReason.getState().set(null)}
        isValidConnection={isValidConnection}
        connectionLineComponent={ConnectionLine}
        connectionRadius={24}
        deleteKeyCode={null}
        nodesDraggable={editing}
        nodesConnectable={editing}
        minZoom={0.3}
        maxZoom={1.6}
        nodeOrigin={[0, 0]}
        proOptions={{ hideAttribution: true }}
        onlyRenderVisibleElements={false}
        fitView={false}
        zoomOnDoubleClick={false}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1.2} color="var(--canvas-dot)" />
        {nodes.length > 20 ? <MiniMap pannable zoomable className="fb-minimap" /> : null}
      </ReactFlow>

      <div className="fb-cbar is-top">
        <nav className="fb-crumbs" aria-label="Workflow path">
          {trail.map((id, i) => {
            const w = wfOf(doc, id);
            const last = i === trail.length - 1;
            return (
              <span key={id} className="x-c">
                {i ? <span className="x-sep" aria-hidden>›</span> : null}
                <a
                  href={workflowHref(id, trail.slice(0, i))}
                  className={last ? 'x-here' : undefined}
                  aria-current={last ? 'page' : undefined}
                  title={i ? `Open ${w?.name ?? id}` : `Open the root workflow, ${w?.name ?? id}`}
                >
                  <span className={`x-mono${i ? '' : ' is-root'}`} aria-hidden>
                    {monogram(w?.name ?? id)}
                  </span>
                  <span className="x-n">{w?.name ?? id}</span>
                </a>
              </span>
            );
          })}
        </nav>
        <div className="x-tools">
          <span className="x-lbl">Draw</span>
          <Segmented
            small
            label="Kind of the next connection you draw"
            value={drawKind}
            onChange={(v) => editor().getState().setUi({ drawKind: v })}
            options={(['handoff', 'dispatch', 'message', 'after'] as const).map((k) => ({ value: k, label: <WireGlyph kind={k} />, title: `${WIRE[k].word}: ${WIRE[k].hint}` }))}
          />
          <Button small kind="ghost" disabled={!editing} onClick={() => editor().getState().setUi({ tidyTick: Date.now() })} title={editing ? 'Lay the blocks out left to right' : 'Press Edit at the top to rearrange'}>
            Tidy up
          </Button>
          <Button small kind="ghost" onClick={fit} title="Fit the workflow in view">
            Fit
          </Button>
        </div>
      </div>

      <div className="fb-cbar is-bottom">
        <span className="x-count">
          {wf?.steps.length ?? 0} blocks · {wf?.connections.length ?? 0} connections
        </span>
        <button type="button" className={`fb-probs${drawer ? ' is-on' : ''}`} onClick={() => editor().getState().setUi({ drawer: !drawer })} aria-expanded={drawer}>
          {errs ? <span className="st-err">✗ {errs} error{errs > 1 ? 's' : ''}</span> : <span className="st-ok">✓ No errors</span>}
          {warns ? <span className="st-warn">! {warns} warning{warns > 1 ? 's' : ''}</span> : null}
          <span className="x-caret" aria-hidden>
            {drawer ? '▾' : '▴'}
          </span>
        </button>
      </div>

      {drawer ? <ValidateDrawer /> : null}
      <KeyHandler />
    </div>
  );
}

/** A tiny sample of each wire style for the Draw picker. */
export function WireGlyph({ kind }: { kind: 'handoff' | 'dispatch' | 'message' | 'after' | 'loop' }) {
  return (
    <span className="fb-wg">
      <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden>
        <line x1="2" y1="5" x2="18" y2="5" className={`w-${kind}`} />
        {kind === 'message' ? <circle cx="3" cy="5" r="2.4" className="m-ring" /> : null}
        {kind === 'handoff' || kind === 'loop' ? <path d="M15,1.5 L21,5 L15,8.5 z" className="m-fill" /> : kind === 'dispatch' ? <path d="M14,5 L21,1 M14,5 L21,5 M14,5 L21,9" className="m-line" /> : <path d="M16,1.5 L21,5 L16,8.5" className="m-line" fill="none" />}
      </svg>
      {WIRE[kind].word}
    </span>
  );
}

function KeyHandler() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (editor().getState().ui.selection) {
          e.preventDefault();
          deleteSelection();
        }
      }
      if (e.key === 'Escape') {
        const st = editor().getState();
        if (st.ui.picker) return;
        if (st.ui.selection) return st.select(null);
        const r = st.route;
        const trail = trailFor(st.doc, currentWorkflow(st), r.screen === 'workflow' ? r.via : undefined, trailTo);
        if (trail.length > 1) enterWorkflow(trail[trail.length - 2]!, trail.slice(0, -2));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
