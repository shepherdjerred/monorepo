/**
 * REST routes mounted under `/api/incidents`: the live stream and the two
 * machine signal producers. Commands and queries go through tRPC.
 */
import { streamEventBusSSE } from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  incidentIdentifier,
  INCIDENT_STREAM_EVENT,
  IncidentSignalBatchSchema,
  parseIncidentNumber,
} from "#shared/contract.ts";
import { MentionsInputSchema } from "#shared/mentions-contract.ts";
import { AlertmanagerWebhookSchema } from "#shared/alertmanager.ts";
import { reportRejectedMachine } from "@shepherdjerred/bugsink-config/server";
import { IncidentError } from "#domain/errors.ts";
import { hasBearer } from "#server/bearer.ts";
import type { IncidentEventBus } from "#server/event-bus.ts";
import type { IncidentsService } from "#server/service.ts";

export type IncidentRoutesOptions = {
  readonly service: IncidentsService;
  readonly bus: IncidentEventBus;
  /** Alertmanager receiver bearer token; the route answers 503 without one. */
  readonly webhookToken: string | undefined;
  /** Bearer token for `/internal/signals` (Temporal ops-snapshot). */
  readonly opsIngestToken: string | undefined;
  readonly heartbeatMs: number;
};

async function jsonBody(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    return undefined;
  }
}

function authorize(
  context: Context,
  token: string | undefined,
): Response | null {
  if (token === undefined || token === "")
    return context.json({ error: "Receiver is not configured" }, 503);
  if (hasBearer(context.req.header("authorization"), token)) return null;
  reportRejectedMachine({
    operation: "incidents-ingest-auth",
    service: "hub",
    module: "incidents",
    route: context.req.path,
  });
  return context.json({ error: "Unauthorized" }, 401);
}

export function registerIncidentRoutes(
  app: Hono,
  options: IncidentRoutesOptions,
): void {
  app.get("/events/stream", async (context) => {
    const settings = await options.service.settings();
    if (!settings.enabled) return context.json({ error: "Not found" }, 404);
    const filter = context.req.query("incident");
    const number = filter === undefined ? null : parseIncidentNumber(filter);
    if (filter !== undefined && number === null)
      return context.json(
        { error: `"${filter}" is not an incident reference` },
        400,
      );
    const identifier = number === null ? null : incidentIdentifier(number);
    return streamSSE(context, (stream) =>
      streamEventBusSSE(stream, {
        bus: options.bus,
        heartbeatMs: options.heartbeatMs,
        filter: (frame) =>
          identifier === null || frame.identifier === identifier,
        format: (frame) => ({
          event: INCIDENT_STREAM_EVENT,
          id: `${frame.incidentId}:${String(frame.revision)}`,
          data: JSON.stringify(frame),
        }),
        // Turning incidents off ends open streams within one heartbeat.
        onHeartbeat: async () => {
          const current = await options.service.settings();
          return current.enabled;
        },
      }),
    );
  });

  app.get("/mentions", async (context) => {
    const rawLimit = context.req.query("limit");
    const rawLocalOnly = context.req.query("localOnly");
    const parsed = MentionsInputSchema.safeParse({
      ref: context.req.query("ref") ?? "",
      ...(rawLimit === undefined ? {} : { limit: Number(rawLimit) }),
      ...(rawLocalOnly === undefined
        ? {}
        : {
            localOnly:
              rawLocalOnly === "1" || rawLocalOnly === "true"
                ? true
                : rawLocalOnly === "0" || rawLocalOnly === "false"
                  ? false
                  : rawLocalOnly,
          }),
    });
    if (!parsed.success) {
      return context.json(
        { error: "Invalid mentions query", issues: parsed.error.issues },
        400,
      );
    }
    try {
      return context.json(await options.service.mentions(parsed.data), 200);
    } catch (error: unknown) {
      if (error instanceof IncidentError && error.code === "BAD_REQUEST") {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

  app.post("/alertmanager", async (context) => {
    const refused = authorize(context, options.webhookToken);
    if (refused !== null) return refused;
    const parsed = AlertmanagerWebhookSchema.safeParse(await jsonBody(context));
    return parsed.success
      ? context.json(await options.service.alertmanager(parsed.data), 202)
      : context.json(
          {
            error: "Invalid Alertmanager webhook",
            issues: parsed.error.issues,
          },
          400,
        );
  });

  app.post("/internal/signals", async (context) => {
    const refused = authorize(context, options.opsIngestToken);
    if (refused !== null) return refused;
    const parsed = IncidentSignalBatchSchema.safeParse(await jsonBody(context));
    return parsed.success
      ? context.json(
          await options.service.applySignals(parsed.data.signals),
          202,
        )
      : context.json(
          { error: "Invalid signal batch", issues: parsed.error.issues },
          400,
        );
  });
}
