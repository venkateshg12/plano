import type { NextConfig } from "next";

/*
  Where the browser opens the realtime WebSocket. The WebSocket goes straight to the API (the /backend proxy is
  HTTP only), so it needs the API's own address. NEXT_PUBLIC_REALTIME_URL wins when set. Otherwise it is
  worked out from API_PROXY_TARGET, the API address the proxy already uses: a deploy that forgot the separate
  variable still connects, instead of every browser trying ws://localhost and waiting forever.
 */
const realtimeUrlFrom = (apiOrigin: string | undefined): string | undefined => {
  if (!apiOrigin) return undefined;
  try {
    const url = new URL(apiOrigin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/realtime";
    url.search = "";
    return url.toString();
  } catch {
    return undefined;
  }
};

const realtimeUrl = process.env.NEXT_PUBLIC_REALTIME_URL || realtimeUrlFrom(process.env.API_PROXY_TARGET);

if (!realtimeUrl && process.env.VERCEL) {
  console.warn(
    "No realtime address: set NEXT_PUBLIC_REALTIME_URL (wss://<api>/realtime) or API_PROXY_TARGET, or the canvas will never connect."
  );
}

const nextConfig: NextConfig = {
  // A second build output directory for tests (NEXT_DIST_DIR=.next-e2e), so a test build can never overwrite the
  // folder a running `pnpm dev` is using.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Inlined into the browser bundle at build time (the API's address is public anyway: browsers connect to it).
  env: realtimeUrl ? { NEXT_PUBLIC_REALTIME_URL: realtimeUrl } : {},
  images: {
    // Google profile photos (Google sign-in avatars).
    remotePatterns: [{ protocol: "https", hostname: "lh3.googleusercontent.com" }],
  },
};

export default nextConfig;
