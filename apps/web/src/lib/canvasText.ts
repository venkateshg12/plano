import { DEFAULT_FONT_SIZE, isFreePoint, stepFontSize } from "@repo/types";
import type { CanvasFlowNode } from "@/types";

// A text box never shrinks below this, however small its text gets.
const MIN_TEXT_WIDTH = 40;
const MIN_TEXT_HEIGHT = 24;

const dimension = (node: CanvasFlowNode, key: "width" | "height"): number | undefined => {
  const value = node.measured?.[key] ?? node.style?.[key] ?? node[key];
  return typeof value === "number" ? value : undefined;
};

/*
  What changes when a node's label is made one step larger or smaller, as a patch for React Flow's
  `updateNode` (which goes through the same change path as every other edit: synced, undoable). A shape
  keeps its box, as a label is text inside a shape. A free text box *is* its text, so it scales with it.
  Returns null when there is nothing to do: a line end point, or the size is already at that end.
 */
export const fontSizePatch = (node: CanvasFlowNode, direction: 1 | -1): Partial<CanvasFlowNode> | null => {
  if (isFreePoint(node.data.shape)) return null;

  const current = node.data.fontSize ?? DEFAULT_FONT_SIZE;
  const next = stepFontSize(current, direction);
  if (next === current) return null;

  const patch: Partial<CanvasFlowNode> = { data: { ...node.data, fontSize: next } };
  if (node.data.shape !== "text") return patch;

  const width = dimension(node, "width");
  const height = dimension(node, "height");
  if (width === undefined || height === undefined) return patch;

  const ratio = next / current;
  patch.style = {
    ...node.style,
    width: Math.max(MIN_TEXT_WIDTH, Math.round(width * ratio)),
    height: Math.max(MIN_TEXT_HEIGHT, Math.round(height * ratio)),
  };
  return patch;
};
