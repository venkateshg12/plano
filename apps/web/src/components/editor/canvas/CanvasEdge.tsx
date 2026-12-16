"use client";

import { memo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  useReactFlow,
  useStoreApi,
  type EdgeProps,
  type NodePositionChange,
} from "@xyflow/react";
import { CUSTOM_EDGE_TYPE, isFreePoint, type CanvasEdgeStyle } from "@repo/types";
import type { CanvasFlowEdge, CanvasFlowNode } from "@/types";
import { branchEnd } from "@/lib/canvasBranch";
import { linkedFreePoints } from "@/lib/canvasSnap";
import EdgeStyleToolbar from "./EdgeStyleToolbar";
import { freshStamp, makeFreePoint } from "./freePoint";
import { EdgeMarkerDef } from "./edgeMarkers";
import { dashArrayOf, resolveEdgeStyle } from "./edgeStyle";

type PathParams = Parameters<typeof getSmoothStepPath>[0];

const pathFor = (pathType: CanvasEdgeStyle["pathType"], params: PathParams) => {
  if (pathType === "straight") return getStraightPath(params);
  if (pathType === "curved") return getBezierPath(params);
  return getSmoothStepPath({ ...params, borderRadius: 8 });
};

/*
  A line or arrow with its own arrowheads, so edges look the same whether a person drew them, a template
  brought them, or the AI wrote them server-side. How it runs, how it is drawn and what sits at each end
  come from the edge's data (see edgeStyle.tsx); an edge with no style is the original right-angle arrow.
  Dim at rest, bright on hover/selection, and easy to hit thanks to BaseEdge's wide invisible interaction path.
 */
const CanvasEdge = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  sourceHandleId,
  targetHandleId,
  selected,
  data,
}: EdgeProps<CanvasFlowEdge>) => {
  const { updateEdgeData, getEdge, getEdges, getNode, addNodes, addEdges, screenToFlowPosition } = useReactFlow<
    CanvasFlowNode,
    CanvasFlowEdge
  >();
  const flowStore = useStoreApi<CanvasFlowNode, CanvasFlowEdge>();
  const drag = useRef<{ start: { x: number; y: number }; from: Map<string, { x: number; y: number }>; moved: boolean } | null>(null);
  const label = data?.label ?? "";
  const [isHovered, setIsHovered] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(label);

  const style = resolveEdgeStyle(data);

  /*
    A free end (a line point, handle "point") has no side to leave from, so elbows and curves leave it along
    the line's main direction. An end attached to a shape leaves from the side of the dot it is on.
   */
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const forward = horizontal ? (dx >= 0 ? Position.Right : Position.Left) : dy >= 0 ? Position.Bottom : Position.Top;
  const backward = horizontal ? (dx >= 0 ? Position.Left : Position.Right) : dy >= 0 ? Position.Top : Position.Bottom;
  const sourceFree = sourceHandleId === "point" || (data?.free && !sourceHandleId);
  const targetFree = targetHandleId === "point" || (data?.free && !targetHandleId);
  const fromSide = sourceFree ? forward : sourcePosition;
  const toSide = targetFree ? backward : targetPosition;

  const [edgePath, labelX, labelY] = pathFor(style.pathType, {
    sourceX,
    sourceY,
    sourcePosition: fromSide,
    targetX,
    targetY,
    targetPosition: toSide,
  });

  const changeStyle = (patch: Partial<CanvasEdgeStyle>) => updateEdgeData(id, patch);

  /*
    One-to-many: another arrow from the same start (same node and handle) to a new free end, styled like this
    one, fanned out beside the existing branches. Made with React Flow's own add helpers, so it syncs to the
    room, saves, and undoes in one step like anything else drawn.
   */
  const addBranch = () => {
    const edge = getEdge(id);
    if (!edge) return;
    const sameStart = (other: CanvasFlowEdge) =>
      other.source === edge.source && (other.sourceHandle ?? null) === (edge.sourceHandle ?? null);
    const centreOf = (nodeId: string) => {
      const node = getNode(nodeId);
      if (!node) return null;
      const width = node.measured?.width ?? node.width ?? 0;
      const height = node.measured?.height ?? node.height ?? 0;
      return { x: node.position.x + width / 2, y: node.position.y + height / 2 };
    };
    const siblingEnds = getEdges()
      .filter(sameStart)
      .map((other) => centreOf(other.target))
      .filter((point): point is { x: number; y: number } => point !== null);

    const stamp = freshStamp();
    const end = makeFreePoint(`point-${stamp}-b`, branchEnd({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, siblingEnds));
    addNodes(end);
    addEdges({
      id: `line-${stamp}`,
      type: CUSTOM_EDGE_TYPE,
      source: edge.source,
      sourceHandle: edge.sourceHandle,
      target: end.id,
      // Its end is a free point, so it routes like a free line whatever it starts from.
      data: { ...style, label: "", free: true },
    });
  };

  /*
    Dragging a line by its body moves the whole line: every free end joined to it (all of a branch arrow's
    ends) moves by the pointer's travel. Ends attached to shapes stay where they are, so the line stretches
    from them. The moves go through React Flow's change events like a node drag, so they sync to the room
    and undo as one step. A press that barely moves is left as a click, which selects the line.
   */
  const movablePoints = () =>
    linkedFreePoints(id, getEdges(), (nodeId) => isFreePoint(getNode(nodeId)?.data?.shape));

  const emitMove = (offset: { x: number; y: number }, dragging: boolean) => {
    const current = drag.current;
    if (!current) return;
    const changes: NodePositionChange[] = [...current.from].map(([nodeId, from]) => ({
      id: nodeId,
      type: "position",
      position: { x: from.x + offset.x, y: from.y + offset.y },
      dragging,
    }));
    flowStore.getState().triggerNodeChanges(changes);
  };

  const handlePointerDown = (event: PointerEvent<SVGGElement>) => {
    if (event.button !== 0 || isEditing) return;
    const points = movablePoints();
    if (points.length === 0) return;
    const from = new Map<string, { x: number; y: number }>();
    for (const nodeId of points) {
      const node = getNode(nodeId);
      if (node) from.set(nodeId, { ...node.position });
    }
    drag.current = { start: screenToFlowPosition({ x: event.clientX, y: event.clientY }), from, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<SVGGElement>) => {
    const current = drag.current;
    if (!current) return;
    const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const offset = { x: at.x - current.start.x, y: at.y - current.start.y };
    if (!current.moved && Math.hypot(offset.x, offset.y) * flowStore.getState().transform[2] < 3) return;
    current.moved = true;
    emitMove(offset, true);
  };

  const handlePointerUp = (event: PointerEvent<SVGGElement>) => {
    const current = drag.current;
    if (!current) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (current.moved) {
      const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      emitMove({ x: at.x - current.start.x, y: at.y - current.start.y }, false);
    }
    drag.current = null;
  };

  const startEditing = () => {
    setDraft(label);
    setIsEditing(true);
  };

  const save = () => {
    setIsEditing(false);
    if (draft !== label) updateEdgeData(id, { label: draft.trim() });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      save();
    }
  };

  const active = selected || isHovered;
  const stroke = selected ? "var(--accent-primary)" : isHovered ? "var(--canvas-edge-hover)" : "var(--canvas-edge)";
  const startId = `plano-start-${id}`;
  const endId = `plano-end-${id}`;
  const width = style.strokeWidth + (selected ? 0.5 : 0);

  return (
    <>
      <defs>
        <EdgeMarkerDef id={startId} kind={style.startMarker} color={stroke} />
        <EdgeMarkerDef id={endId} kind={style.endMarker} color={stroke} />
      </defs>
      <g
        // Lines with free ends can be dragged whole, so a press on them must not pan the canvas.
        className={data?.free ? "nopan cursor-move" : undefined}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onDoubleClick={startEditing}
        onPointerDown={data?.free ? handlePointerDown : undefined}
        onPointerMove={data?.free ? handlePointerMove : undefined}
        onPointerUp={data?.free ? handlePointerUp : undefined}
        onPointerCancel={data?.free ? handlePointerUp : undefined}
      >
        <BaseEdge
          id={id}
          path={edgePath}
          markerStart={style.startMarker === "none" ? undefined : `url(#${startId})`}
          markerEnd={style.endMarker === "none" ? undefined : `url(#${endId})`}
          interactionWidth={20}
          style={{
            stroke,
            strokeWidth: width,
            strokeDasharray: dashArrayOf(style.lineStyle, width),
            strokeLinecap: "round",
            strokeLinejoin: "round",
            opacity: active ? 1 : 0.7,
            filter: active ? "drop-shadow(0 0 4px color-mix(in srgb, var(--accent-primary) 35%, transparent))" : undefined,
            transition: "stroke 150ms, opacity 150ms",
          }}
        />
      </g>

      <EdgeLabelRenderer>
        <div
          className="nodrag nopan absolute"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: "all" }}
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
        >
          {isEditing ? (
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={save}
              autoFocus
              placeholder="Edge label..."
              aria-label="Edge label"
              size={Math.max(draft.length, 10)}
              className="rounded-xl border border-brand bg-elevated/95 px-2 py-0.5 text-center font-mono text-xs text-copy-primary shadow-xl outline-none"
            />
          ) : label ? (
            <button
              type="button"
              onDoubleClick={startEditing}
              className="rounded-full border border-surface-border-subtle bg-elevated/90 px-2.5 py-0.5 font-mono text-xs text-copy-secondary shadow-md backdrop-blur-md transition-colors hover:text-copy-primary"
            >
              {label}
            </button>
          ) : selected ? (
            <button
              type="button"
              onDoubleClick={startEditing}
              className="rounded-xl border border-dashed border-surface-border-subtle bg-elevated/60 px-2 py-0.5 font-mono text-[11px] text-copy-faint hover:text-copy-secondary"
            >
              Double-click to label
            </button>
          ) : null}
        </div>
        {selected && !isEditing && (
          <div
            className="absolute"
            // Above the nodes layer, or a free line's end dots would sit on top of the toolbar and swallow its clicks.
            style={{ transform: `translate(-50%, -100%) translate(${labelX}px, ${Math.min(sourceY, targetY, labelY) - 20}px)`, pointerEvents: "all", zIndex: 2000 }}
          >
            <EdgeStyleToolbar style={style} onChange={changeStyle} onAddBranch={addBranch} />
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
};

export default memo(CanvasEdge);
