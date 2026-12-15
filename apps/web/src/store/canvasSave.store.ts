import { create } from "zustand";

/*
  The bridge between the realtime room and the navbar's Save button. The button lives outside the room
  (in EditorNavbar, outside RealtimeProvider), so it must never call a room hook: those throw outside the
  provider. The workspace, which is inside the room, registers `saveNow` here and publishes the server's
  save state. `saveNow` rejects when there is no connection to ask.
 */
type CanvasSaveRegistry = {
    saveNow: (() => Promise<void>) | null;
    /** When the server last confirmed a save of this room. */
    lastSavedAt: number | null;
    /** The server reported that saving failed; cleared by the next successful save. */
    saveError: boolean;
    register: (saveNow: (() => Promise<void>) | null) => void;
    publishStatus: (status: { lastSavedAt: number | null; saveError: boolean }) => void;
};

export const useCanvasSaveStore = create<CanvasSaveRegistry>()((set) => ({
    saveNow: null,
    lastSavedAt: null,
    saveError: false,
    // Leaving a room clears its save state too, so the next room's button starts fresh.
    register: (saveNow) => set(saveNow ? { saveNow } : { saveNow: null, lastSavedAt: null, saveError: false }),
    publishStatus: ({ lastSavedAt, saveError }) => set({ lastSavedAt, saveError }),
}));
