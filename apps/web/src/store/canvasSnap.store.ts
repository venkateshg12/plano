import { create } from "zustand";
import type { HandleId } from "@/lib/canvasSnap";

/*
  What the canvas shows while a line's end is dragged near a shape, and for a moment after it attaches.
  Local to this browser: a collaborator sees the line attach, not this user's hover hints.
 */
type CanvasSnapState = {
  /** The shape the dragged end is near (its dots show), and the dot it will attach to, if any. */
  near: { nodeId: string; handleId: HandleId | null } | null;
  /** The dot a line just attached to, so it can pulse once. */
  connected: { nodeId: string; handleId: HandleId } | null;
  setNear: (near: CanvasSnapState["near"]) => void;
  flashConnected: (target: { nodeId: string; handleId: HandleId }) => void;
};

let flashTimer: ReturnType<typeof setTimeout> | undefined;

export const useCanvasSnapStore = create<CanvasSnapState>()((set) => ({
  near: null,
  connected: null,
  setNear: (near) => set({ near }),
  flashConnected: (target) => {
    clearTimeout(flashTimer);
    set({ near: null, connected: target });
    flashTimer = setTimeout(() => set({ connected: null }), 700);
  },
}));
