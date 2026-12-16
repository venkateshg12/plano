import { describe, expect, it } from "vitest";
import { BRANCH_GAP, branchEnd, presetBranchEnds } from "./canvasBranch";

describe("branchEnd", () => {
  const start = { x: 0, y: 0 };

  it("fans an arrow running right out below, then above, then further out", () => {
    const end = { x: 200, y: 0 };
    const ends = [end];
    for (const expectedY of [BRANCH_GAP, -BRANCH_GAP, 2 * BRANCH_GAP, -2 * BRANCH_GAP]) {
      const next = branchEnd(start, end, ends);
      expect(next).toEqual({ x: 200, y: expectedY });
      ends.push(next);
    }
  });

  it("fans an arrow running down out sideways", () => {
    const end = { x: 10, y: 200 };
    expect(branchEnd(start, end, [end])).toEqual({ x: 10 + BRANCH_GAP, y: 200 });
    expect(branchEnd(start, end, [end, { x: 10 + BRANCH_GAP, y: 200 }])).toEqual({ x: 10 - BRANCH_GAP, y: 200 });
  });

  it("never lands on an existing branch, whichever branch was clicked", () => {
    // A three-way split; the user branches from the top arrow.
    const ends = [-BRANCH_GAP, 0, BRANCH_GAP].map((y) => ({ x: 160, y }));
    const next = branchEnd(start, ends[0]!, ends);
    expect(next).toEqual({ x: 160, y: 2 * BRANCH_GAP });
    expect(ends.some((end) => end.y === next.y)).toBe(false);
  });

  it("treats a missing sibling list as the arrow alone", () => {
    expect(branchEnd(start, { x: 200, y: 0 }, [])).toEqual({ x: 200, y: BRANCH_GAP });
  });
});

describe("presetBranchEnds", () => {
  it("stacks the ends evenly, centred on the start", () => {
    expect(presetBranchEnds({ x: 0, y: 100 }, 160, 3)).toEqual([
      { x: 160, y: 100 - BRANCH_GAP },
      { x: 160, y: 100 },
      { x: 160, y: 100 + BRANCH_GAP },
    ]);
  });

  it("centres an even count around the start", () => {
    const ends = presetBranchEnds({ x: 0, y: 0 }, 100, 2);
    expect(ends.map((end) => end.y)).toEqual([-BRANCH_GAP / 2, BRANCH_GAP / 2]);
  });
});
