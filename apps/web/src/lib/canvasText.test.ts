import { describe, expect, it } from "vitest";
import { CUSTOM_NODE_TYPE, FONT_SIZES, FREE_POINT_SHAPE, type CanvasShape } from "@repo/types";
import type { CanvasFlowNode } from "@/types";
import { fontSizePatch } from "./canvasText";

const node = (shape: CanvasShape, fontSize?: number, size = { width: 200, height: 40 }): CanvasFlowNode => ({
  id: "n1",
  type: CUSTOM_NODE_TYPE,
  position: { x: 0, y: 0 },
  style: size,
  data: { label: "Hello", color: "#1F1F1F", textColor: "#EDEDED", shape, ...(fontSize ? { fontSize } : {}) },
});

describe("fontSizePatch", () => {
  it("steps a shape's label size and leaves its box alone", () => {
    const patch = fontSizePatch(node("rectangle"), 1);
    expect(patch?.data?.fontSize).toBe(14);
    expect(patch?.data?.label).toBe("Hello");
    expect(patch?.style).toBeUndefined();
  });

  it("scales a text box with its text", () => {
    const patch = fontSizePatch(node("text", 16), 1);
    expect(patch?.data?.fontSize).toBe(18);
    expect(patch?.style).toMatchObject({ width: 225, height: 45 });
  });

  it("does not shrink a text box below its minimum", () => {
    const patch = fontSizePatch(node("text", 12, { width: 40, height: 24 }), -1);
    expect(patch?.style).toMatchObject({ width: 40, height: 24 });
  });

  it("does nothing at the end of the scale or for a line end point", () => {
    expect(fontSizePatch(node("rectangle", FONT_SIZES[FONT_SIZES.length - 1]), 1)).toBeNull();
    expect(fontSizePatch(node(FREE_POINT_SHAPE), 1)).toBeNull();
  });
});
