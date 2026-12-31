/**
 * REST routes mounted under `/api/security`: the live SSE event stream,
 * project-agnostic finding ref resolution (`/api/security/findings/:ref`),
 * and operator admin endpoints (`/api/security/admin/retention`).
 * Other commands and queries go through tRPC.
 */
import { streamEventBusSSE } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  FindingRefSchema,
  JsonRecordSchema,
  ProjectSlugSchema,
  SECURITY_STREAM_EVENT,
} from "#shared/contract.ts";
import { RunRetentionInputSchema } from "#shared/retention-contract.ts";
import { NotFoundError, ValidationError } from "#infrastructure/repository.ts";
import type { SecurityEventBus } from "#server/event-bus.ts";
import type { SecurityService } from "#server/service.ts";
import { effectiveActor, viewerFromRequest } from "#server/viewer.ts";

export type SecurityRoutesOptions = {
  readonly bus: SecurityEventBus;
  readonly service: Pick<SecurityService, "resolveFindingRef" | "runRetention">;
  readonly heartbeatMs: number;
};

export function registerSecurityRoutes(
  app: Hono,
  options: SecurityRoutesOptions,
): void {
  app.get("/events/stream", (context) => {
    const rawProject = context.req.query("project");
    let projectSlug: string | null = null;
    if (rawProject !== undefined && rawProject !== "") {
      const parsed = ProjectSlugSchema.safeParse(rawProject);
      if (!parsed.success) {
        return context.json(
          { error: `"${rawProject}" is not a valid project slug` },
          400,
        );
      }
      projectSlug = parsed.data;
    }
    return streamSSE(context, (sse) =>
      streamEventBusSSE(sse, {
        bus: options.bus,
        heartbeatMs: options.heartbeatMs,
        filter: (frame) =>
          projectSlug === null || frame.projectSlug === projectSlug,
        format: (frame, counter) => ({
          event: SECURITY_STREAM_EVENT,
          id: `${frame.projectSlug}:${String(counter)}`,
          data: JSON.stringify(frame),
        }),
      }),
    );
  });

  app.get("/findings/:ref", async (context) => {
    const rawRef = context.req.param("ref");
    const parsed = FindingRefSchema.safeParse(rawRef);
    if (!parsed.success) {
      return context.json(
        { error: `"${rawRef}" is not a valid finding reference` },
        400,
      );
    }
    try {
      const resolved = await options.service.resolveFindingRef(parsed.data);
      const redirect = context.req.query("redirect");
      if (redirect === "1" || redirect === "true") {
        return context.redirect(resolved.path, 302);
      }
      return context.json(resolved, 200);
    } catch (error: unknown) {
      if (error instanceof NotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      throw error;
    }
  });

  app.post("/admin/retention", async (context) => {
    let rawBody: unknown;
    try {
      rawBody = await context.req.json();
    } catch {
      return context.json({ error: "Request body must be valid JSON" }, 400);
    }
    const objectParsed = JsonRecordSchema.safeParse(rawBody);
    if (!objectParsed.success) {
      return context.json({ error: "Request body must be a JSON object" }, 400);
    }

    const viewer = viewerFromRequest(context.req.raw);
    const bodyRecord = objectParsed.data;
    const rawActor = bodyRecord["actor"];
    const actorCandidate = rawActor === undefined ? viewer : rawActor;
    if (actorCandidate === null) {
      return context.json(
        { error: "Actor or Tailscale viewer header is required" },
        401,
      );
    }

    const parsed = RunRetentionInputSchema.safeParse({
      ...bodyRecord,
      actor: actorCandidate,
    });
    if (!parsed.success) {
      return context.json(
        { error: "Invalid retention input", issues: parsed.error.issues },
        400,
      );
    }

    try {
      const result = await options.service.runRetention({
        ...parsed.data,
        actor: effectiveActor(parsed.data.actor, viewer),
      });
      return context.json(result, 200);
    } catch (error: unknown) {
      if (error instanceof NotFoundError) {
        return context.json({ error: error.message }, 404);
      }
      if (error instanceof ValidationError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });
}
