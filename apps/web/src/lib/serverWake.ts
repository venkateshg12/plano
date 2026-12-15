import { isServerUnavailable } from "./serverStatus";

/*
  The API runs on a free tier that sleeps when idle and takes up to a minute to start (longer, or never, if
  the host has stopped it). This module knows whether it is answering, checks on it every 20 seconds while
  it is not, and tells the user: "the server is starting" when an action of theirs could not reach it, then
  "the server is ready, please try again" once it answers. Nothing is resent on the user's behalf.

  It has no React, fetch or store in it: those are passed in (see lib/server.ts), which keeps it testable.
 */

export type ServerState = "unknown" | "waking" | "awake";
/** What the user is told: nothing, "starting, please wait", or "ready, try again". */
export type ServerNotice = "none" | "waiting" | "ready";

export const WAKE_LIMITS = {
  // A health check slower than this is a cold start, not a slow network.
  slowMs: 2_500,
  // While the API is not answering, it is checked this often (start to start).
  pollMs: 20_000,
  // A recent sign of life is trusted for this long before a background check runs again.
  trustAwakeMs: 5 * 60_000,
};

export interface ServerWakeDeps {
  /** Asks the API if it is up. Resolves with the HTTP status, or 0 when nothing answered. */
  ping: () => Promise<number>;
  onState: (state: ServerState) => void;
  onNotice: (notice: ServerNotice) => void;
  /** Called as each check starts, for the "checking again in 12s" countdown. */
  onCheck?: (at: number) => void;
  /** False while nobody can see the page (a background tab): checks pause until it is visible again. */
  canPing?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const createServerWaker = ({
  ping,
  onState,
  onNotice,
  onCheck = () => {},
  canPing = () => true,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: ServerWakeDeps) => {
  let state: ServerState = "unknown";
  let notice: ServerNotice = "none";
  let lastAwakeAt = 0;
  let inFlight: Promise<void> | null = null;

  const setState = (next: ServerState) => {
    if (next === state) return;
    state = next;
    onState(next);
  };

  const setNotice = (next: ServerNotice) => {
    if (next === notice) return;
    notice = next;
    onNotice(next);
  };

  /** Any real answer from the API (not a gateway error) proves it is up. */
  const markAwake = () => {
    lastAwakeAt = now();
    setState("awake");
    // Someone was told to wait: tell them it is ready.
    if (notice === "waiting") setNotice("ready");
  };

  /*
    Checks until the API answers, every `pollMs`. Calls made while it runs share it, so opening the site,
    a keep-alive tick and a failed click never check in parallel.
   */
  const wake = (): Promise<void> => {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        for (;;) {
          const startedAt = now();
          if (canPing()) {
            onCheck(startedAt);
            let settled = false;
            const slow = setTimeout(() => {
              if (!settled) setState("waking");
            }, WAKE_LIMITS.slowMs);
            const status = await ping();
            settled = true;
            clearTimeout(slow);

            if (!isServerUnavailable(status)) {
              markAwake();
              return;
            }
            setState("waking");
          }
          await sleep(Math.max(0, WAKE_LIMITS.pollMs - (now() - startedAt)));
        }
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  /** A background check, skipped when the API answered recently. */
  const wakeIfStale = (): Promise<void> =>
    state === "awake" && now() - lastAwakeAt < WAKE_LIMITS.trustAwakeMs ? Promise.resolve() : wake();

  /*
    A request could not reach the API. If a user asked for it, tell them; either way keep checking until it
    answers. Background reads (the session, project lists) do not interrupt with a popup.
   */
  const reportUnavailable = ({ notify }: { notify: boolean }) => {
    setState("waking");
    if (notify) setNotice("waiting");
    void wake();
  };

  return {
    wake,
    wakeIfStale,
    reportUnavailable,
    markAwake,
    /** True once a check or a request has found the API not answering, until it answers again. */
    isDown: () => state === "waking",
    /** The user closed the popup. */
    dismiss: () => setNotice("none"),
    get state() {
      return state;
    },
    get notice() {
      return notice;
    },
  };
};

export type ServerWaker = ReturnType<typeof createServerWaker>;
