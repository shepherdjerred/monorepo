import { createLogger } from "@shepherdjerred/otel-ts/logger";
import {
  createConsoleServer,
  machineToken,
  type ConsoleEnv,
} from "@shepherdjerred/console-server";
import { TRACKER_SUPPORT_ISSUES_SCOPE } from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { z } from "zod";
import { appRouter } from "./router.ts";
import type { RouterContext } from "./rpc.ts";
import { createEventsStream, type EventsRouteOptions } from "./events-route.ts";
import type { Attachments } from "#infrastructure/attachments.ts";
import { Mentions } from "#infrastructure/mentions/index.ts";
import { TrackerError } from "#domain/error.ts";
import { ActorSchema } from "#shared/actor.ts";
import { avatarSvg } from "#shared/avatar.ts";
import { CLIENT_REQUEST_ID_HEADER } from "#shared/live-updates.ts";
import { MentionsInputSchema } from "#shared/mentions.ts";
import { reportError } from "#infrastructure/observability.ts";

const logger = createLogger({ service: "tracker", module: "http" });

type AppOptions = Omit<
  RouterContext,
  "requestId" | "liveEvents" | "mentions" | "supportIssuesAllowed"
> &
  EventsRouteOptions & {
    mentions?: Mentions | undefined;
    attachments: Attachments;
    attachmentMaxBytes: () => Promise<number>;
    supportIssuesToken?: string | undefined;
    /** The built browser client; defaults to this package's `dist/client`. */
    clientRoot?: string;
  };
const builtClientRoot = `${import.meta.dir}/../../dist/client`;

function supportIssueIdentity(token: string | undefined) {
  return machineToken({
    credentials:
      token === undefined
        ? []
        : [
            {
              id: "support-issues",
              token,
              scopes: [TRACKER_SUPPORT_ISSUES_SCOPE],
            },
          ],
  });
}

function parseBooleanQuery(
  raw: string | undefined,
): boolean | string | undefined {
  if (raw === undefined) return undefined;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return raw;
}

function registerMentionsRoute(
  app: Hono<ConsoleEnv>,
  mentions: Mentions,
): void {
  app.get("/api/mentions", async (c) => {
    const rawLimit = c.req.query("limit");
    const parsed = MentionsInputSchema.safeParse({
      ref: c.req.query("ref") ?? "",
      ...(rawLimit === undefined ? {} : { limit: Number(rawLimit) }),
      localOnly: parseBooleanQuery(c.req.query("localOnly")),
    });
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid mentions query",
          details: z.treeifyError(parsed.error),
        },
        400,
      );
    }
    return c.json(await mentions.byRef(parsed.data), 200);
  });
}

export function createApp(options: AppOptions): Hono<ConsoleEnv> {
  const requests = new Map<string, number>();
  const mentions = options.mentions ?? new Mentions(options.issues.database);
  const events = createEventsStream(options);

  const server = createConsoleServer({
    name: "tracker",
    port: 0,
    identity: [supportIssueIdentity(options.supportIssuesToken)],
    onError: (error, context) => {
      reportError(error, context);
    },
    middleware: (app) => {
      // A browser names its own mutations so it can recognise their change
      // notifications, which can arrive before the mutation response does.
      app.use(async (context, next) => {
        const supplied = context.req.header(CLIENT_REQUEST_ID_HEADER);
        if (supplied !== undefined && !z.uuid().safeParse(supplied).success) {
          return context.json(
            { error: `${CLIENT_REQUEST_ID_HEADER} must be a UUID` },
            400,
          );
        }
        if (supplied !== undefined) {
          context.header("x-request-id", supplied);
        }
        await next();
        if (supplied !== undefined) {
          context.res.headers.set("x-request-id", supplied);
        }
        const route = context.req.path.startsWith("/trpc")
          ? "trpc"
          : context.req.path.startsWith("/attachments/")
            ? "attachment"
            : context.req.path === "/api/attachments"
              ? "upload"
              : context.req.path === "/api/events/stream"
                ? "events"
                : "other";
        const key = `route="${route}",status="${String(context.res.status)}"`;
        requests.set(key, (requests.get(key) ?? 0) + 1);
        return;
      });
      app.get("/healthz", (c) => c.json({ status: "ok" }));
      app.get("/readyz", async (c) => {
        try {
          await options.issues.database.$queryRaw`SELECT 1`;
          return c.json({ status: "ok" });
        } catch {
          return c.json({ status: "unavailable" }, 503);
        }
      });
      app.get("/metrics", async (c) => {
        const [issues, actors] = await Promise.all([
          options.issues.database.issue.groupBy({
            by: ["teamId", "stateId"],
            _count: true,
          }),
          options.issues.database.actor.groupBy({ by: ["kind"], _count: true }),
        ]);
        const [teams, states] = await Promise.all([
          options.issues.database.team.findMany(),
          options.issues.database.workflowState.findMany(),
        ]);
        const totals = new Map<string, number>();
        for (const row of issues) {
          const team = teams.find(({ id }) => id === row.teamId);
          const state = states.find(({ id }) => id === row.stateId);
          if (team === undefined || state === undefined)
            throw new Error("Issue references missing catalog data");
          const key = `team="${team.key}",state_type="${state.type}"`;
          totals.set(key, (totals.get(key) ?? 0) + row._count);
        }
        return c.text(
          [
            "# TYPE tracker_issues_total gauge",
            ...Array.from(
              totals,
              ([key, count]) => `tracker_issues_total{${key}} ${String(count)}`,
            ),
            "# TYPE tracker_actors_total gauge",
            ...actors.map(
              (row) =>
                `tracker_actors_total{kind="${row.kind}"} ${String(row._count)}`,
            ),
            "# TYPE tracker_requests_total counter",
            ...Array.from(
              requests,
              ([key, count]) =>
                `tracker_requests_total{${key}} ${String(count)}`,
            ),
            "# TYPE tracker_event_stream_clients gauge",
            `tracker_event_stream_clients ${String(events.clients())}`,
            "# TYPE tracker_event_stream_changes_total counter",
            `tracker_event_stream_changes_total ${String(events.delivered())}`,
            "",
          ].join("\n"),
          200,
          { "Content-Type": "text/plain; version=0.0.4" },
        );
      });
    },
    trpc: {
      router: appRouter,
      createContext: ({ request, requestId, identity }) => ({
        ...options,
        mentions,
        liveEvents: events.liveEvents,
        requestId: request.headers.get(CLIENT_REQUEST_ID_HEADER) ?? requestId,
        supportIssuesAllowed:
          identity.kind === "machine" &&
          identity.scopes.includes(TRACKER_SUPPORT_ISSUES_SCOPE),
      }),
    },
    staticDir: options.clientRoot ?? builtClientRoot,
    routes: (app) => {
      app.get("/avatars/:filename", (c) => {
        const filename = c.req.param("filename");
        return filename.endsWith(".svg")
          ? c.body(avatarSvg(filename.slice(0, -4)), 200, {
              "Content-Type": "image/svg+xml",
              "Cache-Control": "public, max-age=31536000, immutable",
              "Content-Security-Policy": "default-src 'none'",
            })
          : c.notFound();
      });
      app.get("/attachments/:id/:filename", (c) =>
        options.attachments.download(
          c.req.param("id"),
          c.req.param("filename"),
        ),
      );
      app.post(
        "/api/attachments",
        bodyLimit({ maxSize: 101 * 1024 * 1024 }),
        async (c) => {
          const header = c.req.header("X-Tracker-Actor");
          if (header === undefined || header.length > 16_000)
            return c.json({ error: "An actor is required" }, 400);
          let envelope: unknown;
          try {
            envelope = JSON.parse(
              Buffer.from(header, "base64").toString("utf8"),
            );
          } catch {
            return c.json({ error: "Invalid actor envelope" }, 400);
          }
          const actor = ActorSchema.parse(envelope);
          const form = await c.req.formData();
          const file = form.get("file");
          if (!(file instanceof File))
            return c.json({ error: "One file is required" }, 400);
          const max = await options.attachmentMaxBytes();
          return file.size > max
            ? c.json({ error: "Attachment exceeds the size limit" }, 413)
            : c.json(
                await options.attachments.upload(
                  file,
                  actor,
                  max,
                  c.req.header(CLIENT_REQUEST_ID_HEADER) ?? c.var.requestId,
                ),
                201,
              );
        },
      );
      registerMentionsRoute(app, mentions);
      events.registerRoute(app);
      app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
    },
  });

  server.app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof z.ZodError)
      return c.json(
        { error: "Invalid request", details: z.treeifyError(error) },
        400,
      );
    if (error instanceof TrackerError)
      return c.json(
        { error: error.message },
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "CONFLICT"
            ? 409
            : error.code === "FORBIDDEN"
              ? 403
              : 400,
      );
    logger.error("request_failed", {
      method: c.req.method,
      route: routePath(c),
      error,
    });
    reportError(error, { method: c.req.method, route: routePath(c) });
    return c.json({ error: "Internal server error" }, 500);
  });

  return server.app;
}
