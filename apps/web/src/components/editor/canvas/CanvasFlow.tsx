"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  ReactFlow,
  useReactFlow,
  useStoreApi,
  useViewport,
  type Connection,
  type FinalConnectionState,
  type HandleType,
  type NodeChange,
  type OnConnect,
  type OnDelete,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import {
  CUSTOM_EDGE_TYPE,
  CUSTOM_NODE_TYPE,
  DEFAULT_NODE_COLOR,
  isFreePoint,
  TEXT_NODE_FONT_SIZE,
  type NodeShape,
} from "@repo/types";
import type { CanvasFlowEdge, CanvasFlowNode, DraggedShape } from "@/types";
import { useTheme } from "@/lib/theme";
import { fontSizePatch } from "@/lib/canvasText";
import { presetBranchEnds } from "@/lib/canvasBranch";
import { NEAR_RADIUS, SNAP_RADIUS, nearestBox, nearestHandle, rewireEdges, type Box, type SnapTarget } from "@/lib/canvasSnap";
import { useEditorStore } from "@/store";
import { useCanvasSnapStore } from "@/store/canvasSnap.store";
import CanvasControlBar, { type CanvasHistory } from "./CanvasControlBar";
import CanvasEdge from "./CanvasEdge";
import CanvasNode from "./CanvasNode";
import DragPreview from "./DragPreview";
import { POINT_SIZE, freshStamp, makeFreePoint } from "./freePoint";
import { SHAPE_DRAG_MIME } from "./ShapePanel";

import "@xyflow/react/dist/style.css";

const nodeTypes = { [CUSTOM_NODE_TYPE]: CanvasNode };
const edgeTypes = { [CUSTOM_EDGE_TYPE]: CanvasEdge };

interface CanvasFlowProps {
  nodes: CanvasFlowNode[];
  edges: CanvasFlowEdge[];
  onNodesChange: OnNodesChange<CanvasFlowNode>;
  onEdgesChange: OnEdgesChange<CanvasFlowEdge>;
  onConnect: OnConnect;
  onDelete: OnDelete<CanvasFlowNode, CanvasFlowEdge>;
  draggedShape: DraggedShape | null;
  onDragFinished: () => void;
  /** Undo/redo for the control bar — the room's history, or the local draft's. */
  history: CanvasHistory;
  /** Pointer position in flow space, or null when it leaves. Only collaborative canvases pass these. */
  onCursorMove?: (cursor: { x: number; y: number } | null) => void;
  /** Layers drawn inside the flow (e.g. other people's cursors). */
  children?: ReactNode;
}

/*
  The canvas. Nodes and edges are controlled by the parent — `useFlow` (realtime room) for a saved
  project, `useLocalFlow` (this browser only) for the signed-out draft — so this component knows nothing
  about where they live. The canvas fills its container edge to edge; panels float above it.
 */
// A text box written by double-click starts small; it fits itself to what is typed (see CanvasNode).
const TEXT_BOX_WIDTH = 40;
const TEXT_BOX_HEIGHT = 32;

// Typing in a field (a label, the AI composer, a dialog) owns the keyboard; canvas shortcuts stay out of it.
const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const CanvasFlow = ({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onDelete,
  draggedShape,
  onDragFinished,
  history,
  onCursorMove,
  children,
}: CanvasFlowProps) => {
  const { screenToFlowPosition, addNodes, addEdges, deleteElements, updateNode } = useReactFlow<
    CanvasFlowNode,
    CanvasFlowEdge
  >();
  const setAutoEditNodeId = useEditorStore((state) => state.setAutoEditNodeId);
  const flowStore = useStoreApi<CanvasFlowNode, CanvasFlowEdge>();
  const { zoom } = useViewport();
  const { resolved: theme } = useTheme();
  const counter = useRef(0);
  const lastPointerMove = useRef(0);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  /*
    Fit the view to the canvas it opens with. On an empty canvas React Flow keeps that fit waiting for the
    first node, so the first thing a user draws or writes would be swept to the middle of the screen. Once
    the user adds something themselves, the waiting fit is dropped and it stays where it was put.
   */
  const [fitOnOpen, setFitOnOpen] = useState(true);

  // The latest graph, for handlers that must not be rebuilt on every change (keyboard, drag).
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  useEffect(() => {
    nodesRef.current = nodes;
    edgesRef.current = edges;
  }, [nodes, edges]);

  /*
    Snap-to-connect. While one free line end is dragged, the shape it nears shows its dots; within
    SNAP_RADIUS of a dot the end jumps onto it, and on release every line using that end is rewired to the
    shape (the end point itself is removed), so the line follows the shape from then on. The dot pulses
    once to say it attached. Edges are rewired before the point is removed, because the room deletes a
    removed node's edges.
   */
  const shapeBoxes = useCallback((): Box[] => {
    const { nodeLookup } = flowStore.getState();
    const boxes: Box[] = [];
    for (const node of nodesRef.current) {
      if (isFreePoint(node.data?.shape) || node.hidden) continue;
      const internal = nodeLookup.get(node.id);
      const at = internal?.internals.positionAbsolute ?? node.position;
      const width = internal?.measured.width ?? node.measured?.width ?? node.width ?? 0;
      const height = internal?.measured.height ?? node.measured?.height ?? node.height ?? 0;
      if (width > 0 && height > 0) boxes.push({ id: node.id, x: at.x, y: at.y, width, height });
    }
    return boxes;
  }, [flowStore]);

  const attachPoint = useCallback(
    (pointId: string, target: SnapTarget) => {
      const isFree = (id: string) => isFreePoint(nodesRef.current.find((node) => node.id === id)?.data?.shape);
      const rewired = rewireEdges(edgesRef.current, pointId, target).map((edge) => ({
        ...edge,
        // Routing follows the ends: a line still with a free end keeps leaving along its own direction.
        data: { label: "", ...edge.data, free: isFree(edge.source) || isFree(edge.target) },
      }));
      if (rewired.length === 0) return;
      onEdgesChange(rewired.map((edge) => ({ type: "replace", id: edge.id, item: edge })));
      onNodesChange([{ type: "remove", id: pointId }]);
      useCanvasSnapStore.getState().flashConnected(target);
    },
    [onEdgesChange, onNodesChange]
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange<CanvasFlowNode>[]) => {
      const moves = changes.filter((change) => change.type === "position");
      const move = moves.length === 1 ? moves[0] : null;
      const point = move?.position && move.dragging !== undefined ? nodesRef.current.find((node) => node.id === move.id) : null;
      if (!move || move.type !== "position" || !move.position || !point || !isFreePoint(point.data?.shape)) {
        onNodesChange(changes);
        return;
      }

      const half = POINT_SIZE / 2;
      const centre = { x: move.position.x + half, y: move.position.y + half };
      const boxes = shapeBoxes();
      const target = nearestHandle(centre, boxes, SNAP_RADIUS / zoom);
      const snapped = target
        ? changes.map((change) =>
            change === move ? { ...move, position: { x: target.at.x - half, y: target.at.y - half } } : change
          )
        : changes;
      onNodesChange(snapped);

      const snap = useCanvasSnapStore.getState();
      if (move.dragging) {
        const near = target
          ? { nodeId: target.nodeId, handleId: target.handleId }
          : (() => {
              const box = nearestBox(centre, boxes, NEAR_RADIUS / zoom);
              return box ? { nodeId: box.id, handleId: null } : null;
            })();
        if (near?.nodeId !== snap.near?.nodeId || near?.handleId !== snap.near?.handleId) snap.setNear(near);
        return;
      }

      // Released: attach if over a dot, otherwise just clear the hints.
      if (target) attachPoint(point.id, target);
      else if (snap.near) snap.setNear(null);
    },
    [onNodesChange, shapeBoxes, zoom, attachPoint]
  );

  /*
    An attached end can be pulled off again: drag it (just outside the dot) to another dot to move it there,
    or into empty canvas to leave a free end where it is dropped.
   */
  const reconnectFixed = useRef<HandleType | null>(null);
  const handleReconnectStart = useCallback((_event: unknown, _edge: CanvasFlowEdge, fixed: HandleType) => {
    reconnectFixed.current = fixed;
  }, []);

  const handleReconnect = useCallback(
    (edge: CanvasFlowEdge, connection: Connection) => {
      // React Flow reports the end that stays put; the other end of the connection is the new one.
      const draggedTarget = reconnectFixed.current !== "target";
      const fixedNode = draggedTarget ? edge.source : edge.target;
      const fixedHandle = (draggedTarget ? edge.sourceHandle : edge.targetHandle) ?? null;
      const fromIsFixed = connection.source === fixedNode && (connection.sourceHandle ?? null) === fixedHandle;
      const node = fromIsFixed ? connection.target : connection.source;
      const handle = fromIsFixed ? connection.targetHandle : connection.sourceHandle;
      const item = draggedTarget
        ? { ...edge, target: node, targetHandle: handle }
        : { ...edge, source: node, sourceHandle: handle };
      onEdgesChange([{ type: "replace", id: edge.id, item }]);
    },
    [onEdgesChange]
  );

  const handleReconnectEnd = useCallback(
    (event: globalThis.MouseEvent | TouchEvent, edge: CanvasFlowEdge, fixed: HandleType, state: FinalConnectionState) => {
      reconnectFixed.current = null;
      if (state.isValid || state.toHandle) return;
      const pointer = "changedTouches" in event ? event.changedTouches[0] : event;
      if (!pointer) return;
      const point = makeFreePoint(`point-${freshStamp()}`, screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY }));
      const draggedTarget = fixed !== "target";
      const item = draggedTarget
        ? { ...edge, target: point.id, targetHandle: "point", data: { label: "", ...edge.data, free: true } }
        : { ...edge, source: point.id, sourceHandle: "point", data: { label: "", ...edge.data, free: true } };
      addNodes(point);
      onEdgesChange([{ type: "replace", id: edge.id, item }]);
    },
    [screenToFlowPosition, addNodes, onEdgesChange]
  );

  // Deleting a free line (or one end of it) must not leave its other end behind as a stray dot.
  const handleDelete = useCallback(
    (deleted: { nodes: CanvasFlowNode[]; edges: CanvasFlowEdge[] }) => {
      onDelete(deleted);
      const gone = new Set(deleted.nodes.map((node) => node.id));
      const goneEdges = new Set(deleted.edges.map((edge) => edge.id));
      const kept = edges.filter((edge) => !goneEdges.has(edge.id) && !gone.has(edge.source) && !gone.has(edge.target));
      const stillUsed = new Set(kept.flatMap((edge) => [edge.source, edge.target]));
      const stray = nodes.filter((node) => isFreePoint(node.data?.shape) && !gone.has(node.id) && !stillUsed.has(node.id));
      if (stray.length > 0) void deleteElements({ nodes: stray.map((node) => ({ id: node.id })) });
    },
    [onDelete, nodes, edges, deleteElements]
  );

  const defaultEdgeOptions = useMemo(() => ({ type: CUSTOM_EDGE_TYPE }), []);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent) => {
      if (!onCursorMove) return;
      const now = Date.now();
      if (now - lastPointerMove.current < 40) return;
      lastPointerMove.current = now;
      const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      onCursorMove({ x: Math.round(flowPos.x), y: Math.round(flowPos.y) });
    },
    [screenToFlowPosition, onCursorMove]
  );

  const handlePointerLeave = useCallback(() => {
    onCursorMove?.(null);
  }, [onCursorMove]);

  const handleDragOver = useCallback((event: DragEvent) => {
    if (!event.dataTransfer.types.includes(SHAPE_DRAG_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDragPoint({ x: event.clientX, y: event.clientY });
  }, []);

  const handleDragLeave = useCallback(() => setDragPoint(null), []);

  // The node's centre lands exactly under the cursor: the drop point is converted into flow space
  // (accounting for pan and zoom) and the node is offset by half its size. The viewport is never
  // touched, so dropping the first node neither zooms nor pans.
  const handleDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();
      setDragPoint(null);
      onDragFinished();

      const raw = event.dataTransfer.getData(SHAPE_DRAG_MIME);
      if (!raw) return;

      setFitOnOpen(false);
      try {
        const shape = JSON.parse(raw) as DraggedShape;
        const center = screenToFlowPosition({ x: event.clientX, y: event.clientY });
        counter.current += 1;
        const stamp = `${Date.now()}-${counter.current}`;

        if (shape.edge && shape.branches && shape.branches > 1) {
          // One-to-many: a single start point, several ends, one elbow arrow to each, so the flow visibly divides.
          const from = { x: center.x - shape.width / 2, y: center.y };
          const start = makeFreePoint(`point-${stamp}-a`, from);
          const ends = presetBranchEnds(from, shape.width, shape.branches).map((at, index) =>
            makeFreePoint(`point-${stamp}-b${index}`, at)
          );
          addNodes([start, ...ends]);
          addEdges(
            ends.map((end, index) => ({
              id: `line-${stamp}-${index}`,
              type: CUSTOM_EDGE_TYPE,
              source: start.id,
              target: end.id,
              data: { label: "", free: true, ...shape.edge },
            }))
          );
          return;
        }

        if (shape.edge) {
          // A free line is two small end points joined by an edge; dragging either end reshapes it.
          const start = makeFreePoint(`point-${stamp}-a`, { x: center.x - shape.width / 2, y: center.y + shape.height / 2 });
          const end = makeFreePoint(`point-${stamp}-b`, { x: center.x + shape.width / 2, y: center.y - shape.height / 2 });
          addNodes([start, end]);
          addEdges({
            id: `line-${stamp}`,
            type: CUSTOM_EDGE_TYPE,
            source: start.id,
            target: end.id,
            data: { label: "", free: true, ...shape.edge },
          });
          return;
        }

        addNodes({
          id: `${shape.type}-${stamp}`,
          type: CUSTOM_NODE_TYPE,
          position: { x: center.x - shape.width / 2, y: center.y - shape.height / 2 },
          style: { width: shape.width, height: shape.height },
          data: {
            label: "",
            color: DEFAULT_NODE_COLOR.bg,
            textColor: DEFAULT_NODE_COLOR.text,
            shape: shape.type as NodeShape,
          },
        });
      } catch (error) {
        console.error("Dropped shape payload could not be read:", error);
      }
    },
    [screenToFlowPosition, addNodes, addEdges, onDragFinished]
  );

  /*
    Double-clicking empty canvas writes text there: a borderless text box that starts at the pointer, opens
    straight into typing and grows to the right and downwards as text is typed. React Flow has no pane double-click event, so the wrapper listens and
    checks the click landed on the pane itself, not on a node, edge, panel or toolbar drawn over it.
   */
  const handleDoubleClick = useCallback(
    (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = event.target as Element;
      if (!target.classList.contains("react-flow__pane")) return;

      const center = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      counter.current += 1;
      const id = `text-${Date.now()}-${counter.current}`;

      setFitOnOpen(false);
      setAutoEditNodeId(id);
      addNodes({
        id,
        type: CUSTOM_NODE_TYPE,
        position: { x: center.x, y: center.y - TEXT_BOX_HEIGHT / 2 },
        style: { width: TEXT_BOX_WIDTH, height: TEXT_BOX_HEIGHT },
        data: {
          label: "",
          color: DEFAULT_NODE_COLOR.bg,
          textColor: DEFAULT_NODE_COLOR.text,
          shape: "text",
          fontSize: TEXT_NODE_FONT_SIZE,
        },
      });
    },
    [screenToFlowPosition, addNodes, setAutoEditNodeId]
  );

  // Ctrl/⌘+Shift+> and < make the text of every selected node one step larger or smaller, as in a
  // document editor. `code` is used so the keys work whatever Shift turns them into on this layout.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || isTypingTarget(event.target)) return;
      const direction = event.code === "Period" ? 1 : event.code === "Comma" ? -1 : 0;
      if (direction === 0) return;

      const selected = nodesRef.current.filter((node) => node.selected);
      if (selected.length === 0) return;
      event.preventDefault();
      for (const node of selected) {
        const patch = fontSizePatch(node, direction);
        if (patch) updateNode(node.id, patch);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [updateNode]);

  return (
    <div
      className="absolute inset-0 select-none bg-base"
      onDoubleClick={handleDoubleClick}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <ReactFlow<CanvasFlowNode, CanvasFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={defaultEdgeOptions}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onReconnectStart={handleReconnectStart}
        onReconnect={handleReconnect}
        onReconnectEnd={handleReconnectEnd}
        onConnect={onConnect}
        onDelete={handleDelete}
        deleteKeyCode={["Backspace", "Delete"]}
        connectionMode={ConnectionMode.Loose}
        // Double-click on empty canvas writes text (see handleDoubleClick) instead of zooming in.
        zoomOnDoubleClick={false}
        fitView={fitOnOpen}
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.2}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        colorMode={theme}
        className="!bg-base text-copy-primary"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--canvas-dot)" />
        <MiniMap pannable zoomable position="bottom-right" className="!bottom-14 !right-4" />
        {children}
        <CanvasControlBar history={history} />
      </ReactFlow>

      {draggedShape && dragPoint && <DragPreview shape={draggedShape} position={dragPoint} zoom={zoom} />}
    </div>
  );
};

export default CanvasFlow;
