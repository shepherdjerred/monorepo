import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { LibraryScanSummary } from "#automation/library-scan.ts";

export type LibraryScanAdministration = {
  scan: (actor: MediaActor) => Promise<LibraryScanSummary>;
};

/** Register after the application's authenticated, CSRF-protected /api middleware. */
export function registerLibraryScanRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  libraryScan: LibraryScanAdministration | undefined,
): void {
  if (libraryScan === undefined) return;
  app.post("/api/v1/manage/library/scan", async (c) => {
    const actor = c.get("actor");
    requireOwner(actor);
    return c.json(await libraryScan.scan(actor), 200);
  });
}
