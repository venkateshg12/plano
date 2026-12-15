import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WAKE_LIMITS, createServerWaker, type ServerNotice, type ServerState } from "./serverWake";

// A fake clock the waker reads, advanced by its own sleeps.
const setup = (answers: number[], { visible = () => true } = {}) => {
  let clock = 0;
  const states: ServerState[] = [];
  const notices: ServerNotice[] = [];
  const checks: number[] = [];
  const ping = vi.fn(async () => answers.shift() ?? 200);
  const waker = createServerWaker({
    ping,
    onState: (state) => states.push(state),
    onNotice: (notice) => notices.push(notice),
    onCheck: (at) => checks.push(at),
    canPing: visible,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { waker, ping, states, notices, checks, advance: (ms: number) => (clock += ms) };
};

describe("createServerWaker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is awake after one answer, and tells nobody anything", async () => {
    const { waker, states, notices } = setup([200]);
    await waker.wake();
    expect(states).toEqual(["awake"]);
    expect(notices).toEqual([]);
  });

  it("checks every 20 seconds until the API answers", async () => {
    const { waker, ping, checks, states } = setup([0, 502, 504, 200]);
    await waker.wake();
    expect(ping).toHaveBeenCalledTimes(4);
    expect(checks).toEqual([0, 1, 2, 3].map((n) => n * WAKE_LIMITS.pollMs));
    expect(states).toEqual(["waking", "awake"]);
  });

  it("keeps checking with no time limit", async () => {
    const { waker, ping } = setup([...Array(60).fill(0), 200]);
    await waker.wake();
    expect(ping).toHaveBeenCalledTimes(61);
  });

  it("does not check while the page is hidden", async () => {
    let visible = false;
    const waits: number[] = [];
    const ping = vi.fn(async () => 200);
    const waker = createServerWaker({
      ping,
      onState: () => {},
      onNotice: () => {},
      canPing: () => visible,
      sleep: async (ms) => {
        waits.push(ms);
        // The tab comes back to the front during the first wait.
        visible = true;
      },
    });
    await waker.wake();
    expect(waits).toHaveLength(1);
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("says waking when a check is slow, before it has answered", async () => {
    let answer!: (status: number) => void;
    const states: ServerState[] = [];
    const waker = createServerWaker({
      ping: () => new Promise((resolve) => (answer = resolve)),
      onState: (state) => states.push(state),
      onNotice: () => {},
    });
    const woken = waker.wake();
    vi.advanceTimersByTime(WAKE_LIMITS.slowMs);
    expect(states).toEqual(["waking"]);
    expect(waker.isDown()).toBe(true);
    answer(200);
    await woken;
    expect(states).toEqual(["waking", "awake"]);
  });

  it("treats any answer the API decided (even an error) as awake", async () => {
    const { waker } = setup([429]);
    await waker.wake();
    expect(waker.state).toBe("awake");
  });

  it("tells a user whose action failed to wait, then that it is ready", async () => {
    const { waker, notices } = setup([0, 0, 200]);
    waker.reportUnavailable({ notify: true });
    expect(waker.notice).toBe("waiting");
    await waker.wake();
    expect(notices).toEqual(["waiting", "ready"]);
    waker.dismiss();
    expect(waker.notice).toBe("none");
  });

  it("does not interrupt anyone for a failed background read", async () => {
    const { waker, notices } = setup([0, 200]);
    waker.reportUnavailable({ notify: false });
    await waker.wake();
    expect(notices).toEqual([]);
    expect(waker.state).toBe("awake");
  });

  it("shares one check loop between callers", async () => {
    const { waker, ping } = setup([0, 200]);
    waker.reportUnavailable({ notify: true });
    await Promise.all([waker.wake(), waker.wakeIfStale()]);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("skips a background check while the API answered recently", async () => {
    const { waker, ping, advance } = setup([200, 200]);
    waker.markAwake();
    await waker.wakeIfStale();
    expect(ping).not.toHaveBeenCalled();
    advance(WAKE_LIMITS.trustAwakeMs);
    await waker.wakeIfStale();
    expect(ping).toHaveBeenCalledTimes(1);
  });
});
