/*
  One-to-many arrows: a flow that splits into several. A branch is just another edge from the same start
  (same node, same handle) to a new free end point, so it is stored, synced and undone like any other line.
  This file only decides where things go; the canvas components create the nodes and edges.
 */

interface Point {
  x: number;
  y: number;
}

/** Distance between neighbouring branch ends, across the direction the arrow runs. */
export const BRANCH_GAP = 70;
/** How many branches the "Branch arrow" preset drops. */
export const PRESET_BRANCHES = 3;

/*
  Where a new branch ends, given the arrow it branches from (`start` → `end`, canvas units) and the ends of
  every edge already leaving that start (`siblingEnds`, the clicked arrow's own end included). Branches fan out
  across the arrow's main direction, one gap beyond the outermost existing end, alternating sides: an arrow
  running right grows branches below, then above, then further below… and one running down grows them to the
  right and left. Placing beyond the outermost end (not by count alone) means a new branch never lands on an
  existing one, whichever branch of a split was clicked.
 */
export const branchEnd = (start: Point, end: Point, siblingEnds: readonly Point[]): Point => {
  const runsAcross = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
  const across = (point: Point) => (runsAcross ? point.y : point.x);
  const spread = siblingEnds.length > 0 ? siblingEnds.map(across) : [across(end)];
  // Odd counts grow on the positive side (below / right), even counts on the negative side.
  const positive = spread.length % 2 === 1;
  const placed = positive ? Math.max(...spread) + BRANCH_GAP : Math.min(...spread) - BRANCH_GAP;
  return runsAcross ? { x: end.x, y: placed } : { x: placed, y: end.y };
};

/*
  The end points of a dropped "Branch arrow": `count` ends stacked evenly to the right of the start,
  centred on it, so the split looks balanced (one straight across in the middle when the count is odd).
 */
export const presetBranchEnds = (start: Point, run: number, count: number): Point[] =>
  Array.from({ length: count }, (_, index) => ({
    x: start.x + run,
    y: start.y + (index - (count - 1) / 2) * BRANCH_GAP,
  }));
