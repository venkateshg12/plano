import { describe, expect, it } from "vitest";
import { linkedFreePoints, nearestBox, nearestHandle, rewireEdges, type Box } from "./canvasSnap";

const box: Box = { id: "db", x: 100, y: 100, width: 200, height: 100 };

describe("nearestHandle", () => {
  it("snaps to the closest dot within the radius", () => {
    expect(nearestHandle({ x: 305, y: 148 }, [box], 28)).toEqual({ nodeId: "db", handleId: "right", at: { x: 300, y: 150 } });
    expect(nearestHandle({ x: 200, y: 90 }, [box], 28)?.handleId).toBe("top");
  });

  it("returns null when no dot is close enough", () => {
    expect(nearestHandle({ x: 200, y: 150 }, [box], 28)).toBeNull();
  });
});

describe("nearestBox", () => {
  it("finds a shape the point is near", () => {
    expect(nearestBox({ x: 60, y: 150 }, [box], 80)?.id).toBe("db");
    expect(nearestBox({ x: 0, y: 150 }, [box], 80)).toBeNull();
  });
});

describe("rewireEdges", () => {
  it("moves every end that used the point onto the dot", () => {
    const edges = [
      { id: "a", source: "p", target: "q" },
      { id: "b", source: "x", target: "p" },
      { id: "c", source: "x", target: "y" },
    ];
    expect(rewireEdges(edges, "p", { nodeId: "db", handleId: "left" })).toEqual([
      { id: "a", source: "db", sourceHandle: "left", target: "q" },
      { id: "b", source: "x", target: "db", targetHandle: "left" },
    ]);
  });
});

describe("linkedFreePoints", () => {
  const free = new Set(["s", "e1", "e2", "e3"]);
  const edges = [
    { id: "l1", source: "s", target: "e1" },
    { id: "l2", source: "s", target: "e2" },
    { id: "l3", source: "shape", target: "e3" },
  ];

  it("collects a branch arrow's free ends together", () => {
    expect(linkedFreePoints("l1", edges, (id) => free.has(id)).sort()).toEqual(["e1", "e2", "s"]);
  });

  it("leaves an end on a shape out", () => {
    expect(linkedFreePoints("l3", edges, (id) => free.has(id))).toEqual(["e3"]);
  });
});
