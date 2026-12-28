import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { DownloadsStatus } from "#shared/household/downloads.ts";

/** Refuses a new request while requests are switched off. */
export function requestsGuard(enabled: () => Promise<boolean>) {
  return async () => {
    if (!(await enabled()))
      throw new MediaError(
        "requests_disabled",
        "New media requests are disabled during rollout",
        503,
      );
  };
}

/** Whether new downloads may start: cached `media-acquisition-enabled` snapshot on read. */
export function registerDownloadsRoute(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  enabled: () => Promise<boolean>,
) {
  app.get("/api/v1/downloads/status", async (c) =>
    c.json({ enabled: await enabled() } satisfies DownloadsStatus),
  );
}
