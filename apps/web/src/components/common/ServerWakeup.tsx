"use client";

import { useEffect, useState } from "react";
import { CircleCheck, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SERVER_POLL_SECONDS, serverWaker } from "@/lib/server";
import { useServerStore } from "@/store/server.store";

// The free tier puts the API to sleep after about 15 idle minutes; a visible tab checks in more often.
const KEEP_ALIVE_MS = 10 * 60_000;

const formatDuration = (seconds: number) =>
  seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;

/*
  The free-tier API sleeps when idle, and may be down for longer. This component:
  - checks on it as soon as the site opens, in the background, so it is usually up before anyone needs it
    (the canvas itself never waits: it works without the API);
  - keeps it awake while the tab is visible;
  - when an action of the user's could not reach it, says so, checks every 20 seconds, and then says it is
    ready so they can try again. Nothing is resent for them.
 */
const ServerWakeup = () => {
  const notice = useServerStore((state) => state.notice);
  const wakingSince = useServerStore((state) => state.wakingSince);
  const lastCheckAt = useServerStore((state) => state.lastCheckAt);
  const [now, setNow] = useState(() => Date.now());
  // Closing the "starting" popup hides it until the server is ready; the "ready" one still appears.
  const [hidWaiting, setHidWaiting] = useState(false);

  useEffect(() => {
    void serverWaker.wake();

    const keepAlive = setInterval(() => {
      if (document.visibilityState === "visible") void serverWaker.wakeIfStale();
    }, KEEP_ALIVE_MS);
    // Back to a tab left in the background: the API may have gone to sleep meanwhile.
    const onVisible = () => {
      if (document.visibilityState === "visible") void serverWaker.wakeIfStale();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(keepAlive);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const waiting = notice === "waiting";
  const ready = notice === "ready";

  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [waiting]);

  const close = () => {
    if (waiting) setHidWaiting(true);
    else {
      setHidWaiting(false);
      serverWaker.dismiss();
    }
  };

  const open = ready || (waiting && !hidWaiting);
  const waited = wakingSince ? Math.max(0, Math.round((now - wakingSince) / 1000)) : 0;
  const nextCheck = lastCheckAt
    ? Math.max(0, Math.ceil(SERVER_POLL_SECONDS - (now - lastCheckAt) / 1000))
    : SERVER_POLL_SECONDS;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-sm rounded-3xl">
        {ready ? (
          <>
            <DialogHeader className="items-center text-center">
              <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-state-success/10 text-state-success">
                <CircleCheck className="h-6 w-6" />
              </span>
              <DialogTitle>The server is ready</DialogTitle>
              <DialogDescription>It&apos;s up and running now. Please try again.</DialogDescription>
            </DialogHeader>
            <DialogFooter className="sm:justify-center">
              <Button onClick={close} className="w-full" autoFocus>
                OK
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="items-center text-center">
              <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-dim text-brand">
                <Server className="h-6 w-6 animate-pulse" />
              </span>
              <DialogTitle>The server is starting</DialogTitle>
              <DialogDescription>
                {`Plano runs on a free hosting plan that sleeps when nobody is using it, so what you just did couldn't reach it. We're checking every ${SERVER_POLL_SECONDS} seconds and will tell you as soon as it's ready. You can keep drawing meanwhile.`}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-1 flex items-center justify-between rounded-xl border border-surface-border-subtle bg-surface px-3 py-2 font-mono text-xs text-copy-muted" role="status" aria-live="off">
              <span>Waiting {formatDuration(waited)}</span>
              <span>{nextCheck > 0 ? `Checking again in ${nextCheck}s` : "Checking…"}</span>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ServerWakeup;
