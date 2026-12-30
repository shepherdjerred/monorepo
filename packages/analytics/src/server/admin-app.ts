import { randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
  consoleErrorReportingFromEnv,
  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Context } from "hono";
import type { z } from "zod";
import type { NormalizedEvent } from "#domain/normalize.ts";
import type { IngestRateLimiter } from "#domain/rate-limit.ts";
import {
  createAnalyticsMetrics,
  type AnalyticsMetrics,
} from "#infrastructure/metrics.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  DEFAULT_ADMIN_PORT,
  DiscordArchiveDailyStatsSyncPayloadSchema,
  DiscordArchiveMembersSyncPayloadSchema,
  MaintenanceRequestSchema,
  PinterestSyncPayloadSchema,
  StormDiscordInvitesSyncPayloadSchema,
  type StormDiscordInvitesSyncPayload,
} from "#shared/ingest-contract.ts";
import { RetentionPruneRequestSchema } from "#shared/retention-contract.ts";
import { mountConsoleTelemetry } from "./console-telemetry-route.ts";
import { appRouter } from "./router.ts";

export type AdminServerDeps = {
  readonly repo: AnalyticsRepository;
  readonly metrics?: AnalyticsMetrics | undefined;
  readonly internalToken?: string | undefined;
  readonly sqlExplorerEnabled?: (() => Promise<boolean>) | undefined;
  /** Required, so that forgetting the flag does not leave collection on. */
  readonly consoleCaptureEnabled: () => Promise<boolean>;
  readonly consoleLimiterFor?:
    | ((consoleId: string) => IngestRateLimiter)
    | undefined;
  readonly clientRoot?: string | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly onShutdown?: (() => Promise<void>) | undefined;
};

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../../dist/client");

function verifyBearerToken(
  c: Context,
  expectedToken: string | undefined,
): { readonly ok: true } | { readonly ok: false; readonly response: Response } {
  if (expectedToken === undefined || expectedToken.trim().length === 0) {
    return {
      ok: false,
      response: c.json({ error: "internal_token_not_configured" }, 503),
    };
  }
  const authHeader = c.req.header("Authorization")?.trim();
  if (authHeader?.startsWith("Bearer ") !== true) {
    return { ok: false, response: c.json({ error: "unauthorized" }, 401) };
  }
  const provided = authHeader.slice("Bearer ".length).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedToken);
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
    ? { ok: true }
    : { ok: false, response: c.json({ error: "unauthorized" }, 401) };
}

function buildStormDiscordInviteEvents(
  payload: StormDiscordInvitesSyncPayload,
): NormalizedEvent[] {
  const occurredAt = new Date(payload.capturedAt);
  const hourBucket = occurredAt.toISOString().slice(0, 13);
  return payload.invites.map((invite) => ({
    id: randomUUID(),
    occurredAt,
    insertId: `storm_discord_invite:${invite.code}:${hourBucket}`,
    siteKey: "ts-mc",
    stage: "prod",
    source: "discord",
    event: "storm_discord_invite_snapshot",
    distinctId: `discord_invite_${invite.code}`,
    sessionId: null,
    host: null,
    pathname: null,
    referrerDomain: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    guildId: payload.guildId,
    countryCode: null,
    city: null,
    browser: null,
    os: null,
    deviceType: null,
    lcpMs: null,
    inpMs: null,
    cls: null,
    fcpMs: null,
    dwellMs: null,
    maxScrollPct: null,
    properties: {
      surface: invite.surface,
      category: invite.category,
      code: invite.code,
      uses: invite.uses,
      ...(invite.inviter === undefined || invite.inviter === null
        ? {}
        : { inviter: invite.inviter }),
    },
  }));
}

async function parseInternalJsonBody<T extends z.ZodType>(
  c: Context,
  expectedToken: string | undefined,
  schema: T,
  options?: { readonly allowEmpty?: boolean },
): Promise<
  | { readonly ok: true; readonly data: z.infer<T> }
  | { readonly ok: false; readonly response: Response }
> {
  const auth = verifyBearerToken(c, expectedToken);
  if (!auth.ok) return auth;

  let rawBody: unknown = {};
  if (options?.allowEmpty === true) {
    const text = await c.req.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return { ok: false, response: c.json({ error: "invalid_json" }, 400) };
      }
    }
  } else {
    try {
      rawBody = await c.req.json();
    } catch {
      return { ok: false, response: c.json({ error: "invalid_json" }, 400) };
    }
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        {
          error: "validation_failed",
          issues: parsed.error.issues.map((i) => i.message),
        },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

export function createAdminServer(deps: AdminServerDeps): ConsoleServer {
  const metrics = deps.metrics ?? createAnalyticsMetrics();
  const sqlExplorerEnabled =
    deps.sqlExplorerEnabled ?? (() => Promise.resolve(true));
  const staticDir = deps.clientRoot ?? DEFAULT_CLIENT_ROOT;

  return createConsoleServer({
    name: "analytics",
    errorReporting: consoleErrorReportingFromEnv(),
    port: deps.port ?? DEFAULT_ADMIN_PORT,
    ...(deps.hostname === undefined ? {} : { hostname: deps.hostname }),
    identity: [tailscaleIdentity({ trustedProxies: LOOPBACK_PROXIES })],
    metrics: {
      registry: metrics.register,
    },
    health: {
      ready: {
        database: () => deps.repo.ping(),
      },
    },
    trpc: {
      router: appRouter,
      createContext: (input) => ({
        ...input,
        repo: deps.repo,
        metrics,
        sqlExplorerEnabled,
        consoleCaptureEnabled: deps.consoleCaptureEnabled,
      }),
    },
    staticDir,
    spaFallback: true,
    routes: (app) => {
      mountConsoleTelemetry(app, {
        repo: deps.repo,
        metrics,
        enabled: deps.consoleCaptureEnabled,
        limiterFor: deps.consoleLimiterFor,
      });

      app.post("/api/v1/internal/pinterest-sync", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          PinterestSyncPayloadSchema,
        );
        if (!body.ok) return body.response;

        const result = await deps.repo.upsertPinterestSync(body.data);
        metrics.pinterestSyncRowsTotal.inc(
          { kind: "entities" },
          result.entitiesUpserted,
        );
        metrics.pinterestSyncRowsTotal.inc(
          { kind: "metrics" },
          result.metricsUpserted,
        );
        return c.json(result, 200);
      });

      app.post("/api/v1/internal/maintenance", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          MaintenanceRequestSchema,
          { allowEmpty: true },
        );
        if (!body.ok) return body.response;

        const partitionsCreated = await deps.repo.ensurePartitions(
          body.data.monthsAhead,
        );
        const partitionsDropped = await deps.repo.dropExpiredPartitions(
          body.data.retentionMonths,
        );
        const consoleTelemetryDeleted =
          await deps.repo.deleteExpiredConsoleTelemetry();
        console.warn(
          JSON.stringify({
            level: "info",
            message: "console_telemetry_expired",
            consoleTelemetryDeleted,
          }),
        );
        const rollupsRefreshed = await deps.repo.refreshDailyRollups(
          body.data.rollupDays,
        );

        return c.json(
          {
            partitionsCreated,
            partitionsDropped,
            consoleTelemetryDeleted,
            rollupsRefreshed,
          },
          200,
        );
      });

      app.post("/api/v1/internal/retention", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          RetentionPruneRequestSchema,
          { allowEmpty: true },
        );
        if (!body.ok) return body.response;

        const result = await deps.repo.pruneRetention(body.data);
        console.warn(
          JSON.stringify({
            level: "info",
            message: "analytics_retention_run",
            target: result.target,
            dryRun: result.dryRun,
            retentionDays: result.retentionDays,
            batchSize: result.batchSize,
            matchedCount: result.matchedCount,
            deletedCount: result.deletedCount,
            hasMore: result.hasMore,
          }),
        );
        return c.json(result, 200);
      });

      app.post("/api/v1/internal/storm-discord-invites", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          StormDiscordInvitesSyncPayloadSchema,
        );
        if (!body.ok) return body.response;

        const events = buildStormDiscordInviteEvents(body.data);
        const result = await deps.repo.ingestEvents(events, []);
        return c.json(
          {
            inserted: result.inserted,
            duplicates: result.duplicates,
          },
          200,
        );
      });

      app.post("/api/v1/internal/discord-archive-daily-stats", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          DiscordArchiveDailyStatsSyncPayloadSchema,
        );
        if (!body.ok) return body.response;

        return c.json(
          await deps.repo.replaceDiscordArchiveDailyStats(body.data),
          200,
        );
      });

      app.post("/api/v1/internal/discord-archive-members", async (c) => {
        const body = await parseInternalJsonBody(
          c,
          deps.internalToken,
          DiscordArchiveMembersSyncPayloadSchema,
        );
        if (!body.ok) return body.response;

        return c.json(
          await deps.repo.upsertDiscordArchiveMembers(body.data),
          200,
        );
      });

      app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
    },
    ...(deps.onShutdown === undefined ? {} : { onShutdown: deps.onShutdown }),
  });
}
