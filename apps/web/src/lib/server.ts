import { API_URL } from "@/constants/env";
import { useServerStore } from "@/store/server.store";
import type { ApiError } from "@/types";
import { WAKE_LIMITS, createServerWaker } from "./serverWake";

// Shorter than the 20 s between checks, so checks never overlap.
const PING_TIMEOUT_MS = 15_000;

// `/health` checks Postgres too, so the ping also wakes a sleeping database.
const pingHealth = async (): Promise<number> => {
  try {
    const response = await fetch(`${API_URL}/health`, {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    return response.status;
  } catch {
    return 0;
  }
};

/** The app's one view of whether the API is answering. See lib/serverWake.ts. */
export const serverWaker = createServerWaker({
  ping: pingHealth,
  onState: (status) => useServerStore.getState().setStatus(status),
  onNotice: (notice) => useServerStore.getState().setNotice(notice),
  onCheck: (at) => useServerStore.getState().setLastCheckAt(at),
  canPing: () => typeof document === "undefined" || document.visibilityState === "visible",
});

export const SERVER_POLL_SECONDS = WAKE_LIMITS.pollMs / 1000;

export const SERVER_STARTING_CODE = "SERVER_STARTING";

/** What a user action gets when the API is known not to be answering: it is not sent at all. */
export const serverStartingError: ApiError = {
  status: 0,
  code: SERVER_STARTING_CODE,
  message: "The server is starting. We'll let you know when it's ready, then please try again.",
};

/*
  A request a user started by doing something (a button, a form), as opposed to a background read. Reads
  (GET) are the session check, lists and other data the page loads itself; they already have their own
  loading and retry states, so they never raise the popup.
 */
export const isUserAction = (method: string | undefined) =>
  !!method && !["get", "head", "options"].includes(method.toLowerCase());
