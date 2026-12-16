import {
  createConsoleServer,
  type ConsoleEnv,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { z } from "zod";
import {
  AdminStatusFilterSchema,
  MESSAGE_STATUSES,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  listFilter,
  readAdminOverview,
  retryAdminMessage,
  type AdminDependencies,
} from "./admin-operations.ts";
import { adminRouter } from "./admin-router.ts";
import { createMailMetrics, type MailMetrics } from "./metrics.ts";

const NonNegativeIntQuerySchema = z
  .string()
  .trim()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.number().int().nonnegative());

const PositiveIntQuerySchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/u)
  .transform(Number)
  .pipe(z.number().int().min(1).max(200));

const AdminMessagesQuerySchema = z.object({
  status: AdminStatusFilterSchema.optional(),
  clientId: z.string().optional(),
  tag: z.string().optional(),
  q: z.string().optional(),
  limit: PositiveIntQuerySchema.optional(),
  offset: NonNegativeIntQuerySchema.optional(),
});

export type AdminAppDependencies = AdminDependencies & {
  readonly metrics?: MailMetrics;
  readonly clientRoot?: string;
  readonly port?: number;
  readonly hostname?: string;
};

function normalizedQueryValue(raw: string | undefined): string | undefined {
  return raw === undefined || raw.trim().length === 0 ? undefined : raw.trim();
}

/**
 * `/api/admin/*` as REST. The console now reads through the tRPC procedures
 * in `admin-router.ts`; these stay, unchanged, until their request count is
 * zero (serve both, move callers, then delete).
 */
function registerAdminRestRoutes(
  app: Hono<ConsoleEnv>,
  deps: AdminDependencies,
): void {
  app.get("/api/admin/overview", async (c) =>
    c.json(await readAdminOverview(deps), 200),
  );

  app.get("/api/admin/messages", async (c) => {
    const parsedQuery = AdminMessagesQuerySchema.safeParse({
      status: normalizedQueryValue(c.req.query("status")),
      clientId: normalizedQueryValue(c.req.query("clientId")),
      tag: normalizedQueryValue(c.req.query("tag")),
      q: normalizedQueryValue(c.req.query("q")),
      limit: normalizedQueryValue(c.req.query("limit")),
      offset: normalizedQueryValue(c.req.query("offset")),
    });
    return parsedQuery.success
      ? c.json(await deps.store.listMessages(listFilter(parsedQuery.data)), 200)
      : c.json({ error: "Invalid query parameters" }, 400);
  });

  app.get("/api/admin/messages/:id", async (c) => {
    const detail = await deps.store.getMessageDetail(c.req.param("id"));
    return detail === null
      ? c.json({ error: "Message not found" }, 404)
      : c.json(detail, 200);
  });

  app.post("/api/admin/messages/:id/retry", async (c) => {
    const outcome = await retryAdminMessage(deps, c.req.param("id"));
    switch (outcome.kind) {
      case "ok": {
        return c.json(outcome.response, 200);
      }
      case "not_found": {
        return c.json({ error: outcome.error }, 404);
      }
      case "conflict": {
        return c.json({ error: outcome.error }, 409);
      }
    }
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
}

/**
 * The `:7370` listener on the shared server kit: health, `/metrics`, request
 * logs, tracing, the admin tRPC router at `/trpc`, the REST admin API and the
 * console's client build.
 */
export function createAdminServer(deps: AdminAppDependencies): ConsoleServer {
  const metrics = deps.metrics ?? createMailMetrics();
  return createConsoleServer({
    name: "mail",
    errorReporting: {
      dsn: Bun.env["BUGSINK_DSN"],
      environment: Bun.env["ENVIRONMENT"] ?? "production",
      release: Bun.env["VERSION"],
    },
    port: deps.port ?? 7370,
    ...(deps.hostname === undefined ? {} : { hostname: deps.hostname }),
    metrics: {
      registry: metrics.register,
      collect: async () => {
        const byStatus = await deps.store.statusCounts();
        for (const status of MESSAGE_STATUSES) {
          metrics.outboxMessages.set({ status }, byStatus[status]);
        }
        metrics.relayEnabled.set((await deps.isRelayEnabled()) ? 1 : 0);
        const tlsExpiry = await deps.getSmtpTlsCertExpiry?.();
        if (tlsExpiry !== undefined && tlsExpiry !== null) {
          metrics.smtpTlsCertExpiryTimestampSeconds.set(tlsExpiry.epochSeconds);
        }
      },
    },
    health: {
      ready: {
        database: async () => await deps.store.ping(),
        smtp: () => Promise.resolve(deps.isSmtpReady?.() ?? true),
      },
    },
    trpc: {
      router: adminRouter,
      createContext: (input) => ({ ...input, admin: deps }),
    },
    ...(deps.clientRoot === undefined ? {} : { staticDir: deps.clientRoot }),
    routes: (app) => {
      registerAdminRestRoutes(app, deps);
    },
  });
}
