/**
 * The run's graph on the editor's own canvas, read only (docs/runs-workspace.md): every block of
 * the level at work, drawn as the editor draws it, each wearing its run state. Pan, zoom and Fit
 * as on the editor (Figma's and n8n's executions view: the run is shown on the same canvas it was
 * built on). Keyed by level by its parent, so each level fits anew. A click selects a block; a nested workflow opens with a double click or its "Open".
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow, useViewport, type NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import '../canvas/canvas.css';
import '../canvas/workflow-screen.css';
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { BlockNode } from '../canvas/BlockNode';
import { buildFlow, type BlockNode as BlockNodeT } from '../canvas/derive';
import { CanvasModeContext, type CanvasMode, type RunMark } from '../canvas/mode';
import { useWireRoutes } from '../canvas/useWireRoutes';
import { RoutesContext, Wire, WireMarkers } from '../canvas/Wire';
import { Icon } from '../ui/Icon';

const nodeTypes = { block: BlockNode };
const edgeTypes = { wire: Wire };
/** The whole flow, never above 1:1. */
const FIT = { padding: 0.12, maxZoom: 1, minZoom: 0.3 };

export interface RunCanvasProps {
  doc: WorkflowFile;
  workflow: Slug;
  marks: ReadonlyMap<Slug, RunMark>;
  selected?: Slug | undefined;
  onPick: (id: Slug) => void;
  label: string;
  /** Changes when the band is resized: the graph fits its new height, unless you moved it yourself. */
  refit?: number;
}

export function RunCanvas(p: RunCanvasProps) {
  return (
    <ReactFlowProvider>
      <Inner {...p} />
    </ReactFlowProvider>
  );
}

function Inner({ doc, workflow, marks, selected, onPick, label, refit = 0 }: RunCanvasProps) {
  const rf = useReactFlow();
  const derived = useMemo(() => buildFlow(doc, workflow, []), [doc, workflow]);
  const [nodes, setNodes] = useState<BlockNodeT[]>(() => derived.nodes);
  // Keep React Flow's measurements across renders; the selection is the run page's.
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return derived.nodes.map((n) => {
        const o = old.get(n.id);
        return { ...n, ...(o?.measured ? { measured: o.measured } : {}), selected: n.id === selected, draggable: false, connectable: false };
      });
    });
  }, [derived.nodes, selected]);
  const edges = useMemo(() => derived.edges.map((e) => ({ ...e, selectable: false, focusable: false })), [derived.edges]);
  const routes = useWireRoutes(nodes, derived.edges);
  const mode = useMemo<CanvasMode>(() => ({ readOnly: true, doc, run: marks, open: onPick }), [doc, marks, onPick]);

  // Fits once React Flow has measured every block (the band is keyed by level, so each level
  // fits anew).
  const fit = (duration = 0) => void rf.fitView({ ...FIT, duration });
  const ready = useNodesInitialized();
  const fitted = useRef(false);
  useEffect(() => {
    if (!ready || fitted.current) return;
    fitted.current = true;
    requestAnimationFrame(() => fit());
  }, [ready]);
  // A resized band fits the graph to its new room, unless you panned or zoomed it yourself (then
  // your view stays; Fit is one click away).
  const moved = useRef(false);
  useEffect(() => {
    if (!refit || moved.current) return;
    requestAnimationFrame(() => fit(200));
  }, [refit]);

  return (
    <CanvasModeContext.Provider value={mode}>
      <div className="fb-canvas fb-runcanvas is-locked is-read" data-mode="run" aria-label={label} role="group" onMouseDownCapture={focusInPlace}>
        <WireMarkers />
        <RoutesContext.Provider value={routes}>
          <ReactFlow<BlockNodeT>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={(changes: NodeChange<BlockNodeT>[]) => setNodes((ns) => applyMeasures(ns, changes))}
            onMoveStart={(ev) => {
              if (ev) moved.current = true;
            }}
            onNodeClick={(_, n) => onPick(n.id)}
            onNodeDoubleClick={(_, n) => n.data.step.kind === 'workflow' && onPick(n.id)}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable
            edgesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            zoomOnDoubleClick={false}
            minZoom={0.2}
            maxZoom={1.6}
            nodeOrigin={[0, 0]}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={16} size={1.2} color="var(--canvas-dot)" />
          </ReactFlow>
        </RoutesContext.Provider>
        <ZoomBar
          fit={() => {
            moved.current = false;
            fit(200);
          }}
          touched={() => {
            moved.current = true;
          }}
        />
      </div>
    </CanvasModeContext.Provider>
  );
}

/** A click on a block focuses it where it is: the browser's own focus would scroll the page to it
 * (a block is a tab stop), so the run page jumped under the pointer. */
function focusInPlace(e: ReactMouseEvent<HTMLElement>): void {
  const node = e.button === 0 ? (e.target as Element).closest<HTMLElement>('.react-flow__node') : null;
  if (!node) return;
  e.preventDefault();
  node.focus({ preventScroll: true });
}

/** Only sizes come back from React Flow: nothing here moves or selects on its own. */
function applyMeasures(ns: BlockNodeT[], changes: NodeChange<BlockNodeT>[]): BlockNodeT[] {
  const size = new Map<string, { width: number; height: number }>();
  for (const c of changes) if (c.type === 'dimensions' && c.dimensions) size.set(c.id, c.dimensions);
  if (!size.size) return ns;
  return ns.map((n) => (size.has(n.id) ? { ...n, measured: size.get(n.id)! } : n));
}

/** − % + Fit: the editor's zoom bar, without its editing menu. */
function ZoomBar({ fit, touched }: { fit: () => void; touched: () => void }) {
  const rf = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="fb-cbar is-bottom fb-rzoom">
      <div className="fb-ctools" role="toolbar" aria-label="Zoom">
        <button type="button" className="x-tool" aria-label="Zoom out" title="Zoom out" onClick={() => {
            touched();
            void rf.zoomOut({ duration: 150 });
          }}>
          <Icon name="zoomOut" size={16} />
        </button>
        <button type="button" className="x-zoom" title="Zoom to 100%" aria-label={`Zoom ${Math.round(zoom * 100)}%: set to 100%`} onClick={() => {
            touched();
            void rf.zoomTo(1, { duration: 150 });
          }}>
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" className="x-tool" aria-label="Zoom in" title="Zoom in" onClick={() => {
            touched();
            void rf.zoomIn({ duration: 150 });
          }}>
          <Icon name="zoomIn" size={16} />
        </button>
        <button type="button" className="x-tool" aria-label="Fit the whole run" title="Fit the whole run" onClick={fit}>
          <Icon name="fit" size={16} />
        </button>
      </div>
    </div>
  );
}
