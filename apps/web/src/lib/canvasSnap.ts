/*
  Geometry for attaching a free line's end to a shape. A shape has four connection dots, one in the middle
  of each side. When a dragged end comes within SNAP_RADIUS (screen pixels) of one, it jumps onto that dot,
  and on release the line is rewired to the shape, so it follows the shape from then on.
 */

export const SNAP_RADIUS = 28;
// How far outside a shape its dots start showing while an end is dragged towards it.
export const NEAR_RADIUS = 80;

export type Point = { x: number; y: number };
export type Box = { id: string; x: number; y: number; width: number; height: number };
export type HandleId = "top" | "right" | "bottom" | "left";
export type SnapTarget = { nodeId: string; handleId: HandleId; at: Point };

export const handlePoints = (box: Box): Record<HandleId, Point> => ({
  top: { x: box.x + box.width / 2, y: box.y },
  right: { x: box.x + box.width, y: box.y + box.height / 2 },
  bottom: { x: box.x + box.width / 2, y: box.y + box.height },
  left: { x: box.x, y: box.y + box.height / 2 },
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The closest dot within `radius` (flow units) of the point, or null. */
export const nearestHandle = (point: Point, boxes: Box[], radius: number): SnapTarget | null => {
  let best: SnapTarget | null = null;
  let bestDistance = radius;
  for (const box of boxes) {
    for (const [handleId, at] of Object.entries(handlePoints(box)) as [HandleId, Point][]) {
      const d = distance(point, at);
      if (d <= bestDistance) {
        bestDistance = d;
        best = { nodeId: box.id, handleId, at };
      }
    }
  }
  return best;
};

/** The shape whose box, grown by `radius`, contains the point: its dots are shown as a hint. */
export const nearestBox = (point: Point, boxes: Box[], radius: number): Box | null =>
  boxes.find(
    (box) =>
      point.x >= box.x - radius &&
      point.x <= box.x + box.width + radius &&
      point.y >= box.y - radius &&
      point.y <= box.y + box.height + radius
  ) ?? null;

type EdgeEnds = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
};

/** Every edge that used the point, now ending on the shape's dot instead. Others are left out. */
export const rewireEdges = <E extends EdgeEnds>(edges: E[], pointId: string, target: { nodeId: string; handleId: string }): E[] =>
  edges
    .filter((edge) => edge.source === pointId || edge.target === pointId)
    .map((edge) => ({
      ...edge,
      ...(edge.source === pointId ? { source: target.nodeId, sourceHandle: target.handleId } : {}),
      ...(edge.target === pointId ? { target: target.nodeId, targetHandle: target.handleId } : {}),
    }));

/*
  The free ends that move together when a line is dragged by its body: the line's own free ends, and every
  free end joined to them through other lines (so a branch arrow moves as one). Ends on shapes stay put.
 */
export const linkedFreePoints = (edgeId: string, edges: EdgeEnds[], isFree: (nodeId: string) => boolean): string[] => {
  const start = edges.find((edge) => edge.id === edgeId);
  if (!start) return [];
  const found = new Set<string>();
  const queue = [start.source, start.target].filter(isFree);
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (found.has(id)) continue;
    found.add(id);
    for (const edge of edges) {
      if (edge.source === id && isFree(edge.target)) queue.push(edge.target);
      if (edge.target === id && isFree(edge.source)) queue.push(edge.source);
    }
  }
  return [...found];
};
