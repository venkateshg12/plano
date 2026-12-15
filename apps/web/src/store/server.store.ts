import { create } from "zustand";
import { devtools } from "zustand/middleware";
import type { ServerNotice, ServerState } from "@/lib/serverWake";

interface ServerStore {
  status: ServerState;
  // When the API was first found not answering, for the "waiting 1m 20s" counter.
  wakingSince: number | null;
  // When the latest health check started, for the "checking again in 12s" countdown.
  lastCheckAt: number | null;
  notice: ServerNotice;
  setStatus: (status: ServerState) => void;
  setNotice: (notice: ServerNotice) => void;
  setLastCheckAt: (at: number) => void;
}

/* Whether the free-tier API is answering, as `lib/server.ts` reports it. UI state only: nothing here is server data. */
export const useServerStore = create<ServerStore>()(
  devtools(
    (set) => ({
      status: "unknown",
      wakingSince: null,
      lastCheckAt: null,
      notice: "none",
      setStatus: (status) =>
        set(
          (state) => ({
            status,
            wakingSince: status === "waking" ? (state.wakingSince ?? Date.now()) : null,
          }),
          false,
          "setStatus",
        ),
      setNotice: (notice) => set({ notice }, false, "setNotice"),
      setLastCheckAt: (lastCheckAt) => set({ lastCheckAt }, false, "setLastCheckAt"),
    }),
    { name: "ServerStore" },
  ),
);
