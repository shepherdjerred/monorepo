import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import { InvalidSourceMapError, parseSourceMapV3 } from "#domain/source-map.ts";
import type { AdminApiDeps } from "#server/admin-operations.ts";
import {
  AdminCheckInInputSchema,
  CheckInListQuerySchema,
  MAX_SOURCE_MAP_BYTES,
  SelfTestListQuerySchema,
  SourceMapListQuerySchema,
  UploadSourceMapInputSchema,
} from "#shared/verification-contract.ts";

type AdminContext = Context<ConsoleEnv>;

type RouteHelpers = {
  readonly isAuthorizedMutation: (
    c: AdminContext,
    machineToken: string | undefined,
  ) => boolean;
  readonly parseJsonBody: <T>(
    c: AdminContext,
    schema: z.ZodType<T>,
  ) => Promise<
    | { readonly ok: true; readonly data: T }
    | { readonly ok: false; readonly response: Response }
  >;
};

export function registerVerificationRoutes(
  app: Hono<ConsoleEnv>,
  deps: AdminApiDeps,
  helpers: RouteHelpers,
): void {
  app.get("/api/v1/check-ins", async (c) => {
    const parsedQuery = CheckInListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json({ error: "Invalid check-in query parameters." }, 400);
    }
    const result = await deps.repo.listCheckIns(parsedQuery.data);
    return c.json(result, 200);
  });

  app.post("/api/v1/check-ins", async (c) => {
    if (!helpers.isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await helpers.parseJsonBody(c, AdminCheckInInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const saved = await deps.repo.recordCheckInByProjectRef(body.data);
    return saved === null
      ? c.json({ error: "Project not found." }, 404)
      : c.json(saved, 201);
  });

  app.get("/api/v1/self-tests", async (c) => {
    const parsedQuery = SelfTestListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json({ error: "Invalid self-test query parameters." }, 400);
    }
    const result = await deps.repo.listSelfTests(parsedQuery.data);
    return c.json(result, 200);
  });

  app.get("/api/v1/source-maps", async (c) => {
    const parsedQuery = SourceMapListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json({ error: "Invalid source-map query parameters." }, 400);
    }
    const result = await deps.repo.listSourceMaps(parsedQuery.data);
    return c.json(result, 200);
  });

  app.post("/api/v1/source-maps", async (c) => {
    if (!helpers.isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const contentLengthRaw = c.req.header("Content-Length")?.trim();
    if (
      contentLengthRaw !== undefined &&
      /^\d+$/u.test(contentLengthRaw) &&
      Number.parseInt(contentLengthRaw, 10) > MAX_SOURCE_MAP_BYTES + 65_536
    ) {
      return c.json({ error: "payload_too_large" }, 413);
    }
    const body = await helpers.parseJsonBody(c, UploadSourceMapInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const mapJson =
      typeof body.data.map === "string"
        ? body.data.map
        : JSON.stringify(body.data.map);
    const sizeBytes = Buffer.byteLength(mapJson, "utf8");
    if (sizeBytes > MAX_SOURCE_MAP_BYTES) {
      return c.json(
        {
          error: "payload_too_large",
          detail: `Source map exceeds ${String(MAX_SOURCE_MAP_BYTES)} byte limit.`,
        },
        413,
      );
    }
    try {
      parseSourceMapV3(mapJson);
    } catch (error) {
      if (error instanceof InvalidSourceMapError) {
        return c.json(
          { error: "invalid_source_map", detail: error.message },
          400,
        );
      }
      throw error;
    }
    const saved = await deps.repo.upsertSourceMap({
      project: body.data.project,
      release: body.data.release,
      fileUrl: body.data.fileUrl,
      mapJson,
      sizeBytes,
    });
    return saved === null
      ? c.json({ error: "Project not found." }, 404)
      : c.json(saved, 201);
  });
}
