import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { parseInput, readJson } from "#server/validation.ts";
import { AdminProviderIdSchema, type AdminProviderId } from "#shared/admin.ts";
import {
  InteractiveGrabRequestSchema,
  InteractiveSearchRequestSchema,
  type ActiveDownloadsResponse,
  type InteractiveGrabRequest,
  type InteractiveGrabResponse,
  type InteractiveSearchRequest,
  type InteractiveSearchResponse,
  type ProviderTestResponse,
} from "#shared/interactive-search/contract.ts";

export type InteractiveSearchPort = {
  searchReleases: (
    actor: MediaActor,
    mediaId: string,
    input: InteractiveSearchRequest,
  ) => Promise<InteractiveSearchResponse>;
  grabRelease: (
    actor: MediaActor,
    mediaId: string,
    input: InteractiveGrabRequest,
  ) => Promise<InteractiveGrabResponse>;
  activeDownloads: (actor: MediaActor) => Promise<ActiveDownloadsResponse>;
  testProvider: (
    actor: MediaActor,
    providerId: AdminProviderId,
  ) => Promise<ProviderTestResponse>;
};

async function readOptionalJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim().length === 0) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MediaError("invalid_json", "Request body is not valid JSON", 400);
  }
}

export function registerInteractiveSearchRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  port: InteractiveSearchPort,
): void {
  app.post("/api/v1/media/:id/releases/search", async (c) => {
    const input = parseInput(
      InteractiveSearchRequestSchema,
      await readOptionalJson(c.req.raw),
    );
    return c.json(
      await port.searchReleases(c.get("actor"), c.req.param("id"), input),
    );
  });

  app.post("/api/v1/media/:id/releases/grab", async (c) => {
    const input = parseInput(
      InteractiveGrabRequestSchema,
      await readJson(c.req.raw),
    );
    return c.json(
      await port.grabRelease(c.get("actor"), c.req.param("id"), input),
      202,
    );
  });

  app.get("/api/v1/manage/downloads", async (c) =>
    c.json(await port.activeDownloads(c.get("actor"))),
  );

  app.post("/api/v1/manage/providers/:id/test", async (c) =>
    c.json(
      await port.testProvider(
        c.get("actor"),
        parseInput(AdminProviderIdSchema, c.req.param("id")),
      ),
    ),
  );
}
