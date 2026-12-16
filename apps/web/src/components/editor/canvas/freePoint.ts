import { CUSTOM_NODE_TYPE, DEFAULT_NODE_COLOR, FREE_POINT_SHAPE } from "@repo/types";
import type { CanvasFlowNode } from "@/types";

// The end points of a free line are small enough to never be mistaken for a shape, big enough to grab.
export const POINT_SIZE = 16;

/** One end of a free-standing line or arrow, centred on `centre` (canvas units). */
export const makeFreePoint = (id: string, centre: { x: number; y: number }): CanvasFlowNode => ({
  id,
  type: CUSTOM_NODE_TYPE,
  position: { x: centre.x - POINT_SIZE / 2, y: centre.y - POINT_SIZE / 2 },
  style: { width: POINT_SIZE, height: POINT_SIZE },
  data: {
    label: "",
    color: DEFAULT_NODE_COLOR.bg,
    textColor: DEFAULT_NODE_COLOR.text,
    shape: FREE_POINT_SHAPE,
  },
});

let counter = 0;
/** A unique id suffix for nodes and edges made together in one action. */
export const freshStamp = () => `${Date.now()}-${++counter}`;
