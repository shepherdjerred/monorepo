import { Hono } from "hono";
import type {
  ViewerInfo,
  ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ServerHealthWindowSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { SEASONAL_API_PATH } from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  parsePlayersQuery,
  parseStaffIdentityFilters,
  parseStaffNumericFilters,
} from "./app-query-parsers.ts";
import { MAX_INGEST_BODY_BYTES, verifyBearerToken } from "./config.ts";
import { readBoundedBodyText } from "./http-body.ts";
import type { SkinTextureService } from "./skin-textures.ts";
import type { LiveMapPresenceCache } from "./livemap-presence.ts";
import {
  registerLiveMapLocateRoutes,
  registerLiveMapPresenceIngestRoute,
} from "./livemap-routes.ts";
import {
  classifyMetricRoute,
  createStormStatsMetrics,
  type ListenerLabel,
  type StormStatsMetrics,
} from "./metrics.ts";
import {
  DEFAULT_CLIENT_ROOT,
  attachSpaStaticRoutes,
  createStormStatsSecurityHeaders,
} from "./static.ts";
import type { StormStatsStore } from "./store.ts";
import {
  registerTravelReadRoutes,
  registerTravelStaffRoutes,
} from "./travel-routes.ts";

const MAX_LOGGED_INGEST_ISSUES = 20;
const SKIN_HEAD_FILE_PATTERN = /^([0-9a-f]{16,64})\.png$/u;

export type ReadAppDependencies = {
  readonly reportError?: (error: Error) => void;
  readonly store: StormStatsStore;
  readonly skinTextures: SkinTextureService;
  readonly publicEnabled: () => Promise<boolean>;
  readonly metrics?: StormStatsMetrics;
  readonly clientRoot?: string;
  readonly now?: () => Date;
  readonly liveMapPresence?: LiveMapPresenceCache;
  readonly liveMapHmacSecret?: string;
  readonly allowDevCors?: boolean;
};

export type IngestAppDependencies = {
  readonly reportError?: (error: Error) => void;
  readonly store: StormStatsStore;
  readonly ingestToken: string;
  readonly ingestEnabled: () => Promise<boolean>;
  readonly metrics?: StormStatsMetrics;
  readonly maxBodyBytes?: number;
  readonly liveMapPresence?: LiveMapPresenceCache;
  readonly now?: () => Date;
};

function attachRequestMetrics(
  app: Hono,
  metrics: StormStatsMetrics,
  listener: ListenerLabel,
): void {
  app.use("*", async (c, next) => {
    const startedNs = Bun.nanoseconds();
    const route = classifyMetricRoute(c.req.path);
    await next();
    const elapsedSeconds = (Bun.nanoseconds() - startedNs) / 1_000_000_000;
    metrics.httpRequestDurationSeconds.observe(
      { listener, method: c.req.method, route },
      elapsedSeconds,
    );
    metrics.httpRequestsTotal.inc({
      listener,
      method: c.req.method,
      route,
      status: String(c.res.status),
    });
  });
}

function attachErrorHandler(
  app: Hono,
  reportError?: (error: Error) => void,
): void {
  app.onError((error, c) => {
    reportError?.(error);
    console.error(
      JSON.stringify({
        level: "error",
        service: "storm-stats",
        path: c.req.path,
        error: error.message,
      }),
    );
    return c.json({ error: "Internal server error" }, 500);
  });
}

function registerObservabilityRoutes(
  app: Hono,
  store: StormStatsStore,
  metrics: StormStatsMetrics,
): void {
  app.get("/healthz", (c) => c.text("ok", 200));
  app.get("/readyz", (c) =>
    store.ping() ? c.text("ready", 200) : c.text("not ready", 503),
  );
  app.get("/metrics", async () => {
    metrics.playersTotal.set(store.playerCount());
    metrics.onlinePlayersGauge.set(store.onlineCount());
    return new Response(await metrics.register.metrics(), {
      status: 200,
      headers: { "Content-Type": metrics.register.contentType },
    });
  });
}

function registerV1ReadRoutes(
  app: Hono,
  deps: ReadAppDependencies,
  viewer: ViewerRole,
): void {
  const nowFn = deps.now ?? (() => new Date());

  app.get("/api/v1/viewer", async (c) => {
    const publicEnabled = await deps.publicEnabled();
    const payload: ViewerInfo = {
      role: viewer,
      serverName: deps.store.serverName(),
      publicEnabled,
      generatedAt: nowFn().toISOString(),
    };
    return c.json(payload, 200);
  });

  if (viewer === "public") {
    app.use("/api/v1/*", async (c, next) => {
      if (c.req.path === "/api/v1/viewer") {
        await next();
        return;
      }
      if (!(await deps.publicEnabled())) {
        return c.json({ error: "Public stats temporarily unavailable" }, 503);
      }
      await next();
      return;
    });
  }

  app.get("/api/v1/overview", (c) =>
    c.json(deps.store.getOverview(nowFn()), 200),
  );

  // Not `/api/v1/activity`: EasyPrivacy (enabled by default in uBlock Origin)
  // blocks first-party XHR matching `/api/v1/activity|`.
  app.get("/api/v1/trends", (c) =>
    c.json(deps.store.getActivity(nowFn()), 200),
  );

  app.get("/api/v1/players", (c) =>
    c.json(deps.store.getPlayers(parsePlayersQuery(c), viewer, nowFn()), 200),
  );

  app.get("/api/v1/players/:id", (c) => {
    const profile = deps.store.getPlayerProfile(c.req.param("id"), nowFn());
    return profile === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(profile, 200);
  });

  const overviewRoutes: readonly [string, (now: Date) => unknown][] = [
    ["/api/v1/pvp", (now) => deps.store.getPvpOverview(now)],
    ["/api/v1/gameplay", (now) => deps.store.getGameplayOverview(now)],
    ["/api/v1/progression", (now) => deps.store.getProgressionOverview(now)],
    [SEASONAL_API_PATH, (now) => deps.store.getSeasonalOverview(now)],
    ["/api/v1/economy", (now) => deps.store.getEconomyOverview(now)],
    ["/api/v1/minigames", (now) => deps.store.getMinigamesOverview(now)],
  ];
  for (const [path, query] of overviewRoutes) {
    app.get(path, (c) => c.json(query(nowFn()), 200));
  }

  app.get("/api/v1/minigames/rwf/matches/:id", (c) => {
    const match = deps.store.getRwfMatchDetail(c.req.param("id"), nowFn());
    return match === null
      ? c.json({ error: "Match not found" }, 404)
      : c.json(match, 200);
  });

  // Same-origin skin PNGs: the CSP only allows `img-src 'self' data:`, and
  // the neutral path avoids the avatar/track/ad words content blockers match.
  app.get("/api/v1/heads/:file", async (c) => {
    const hash = SKIN_HEAD_FILE_PATTERN.exec(c.req.param("file"))?.[1];
    if (hash === undefined) {
      return c.json({ error: "Invalid skin hash" }, 400);
    }
    const outcome = await deps.skinTextures.get(hash);
    if (outcome.kind === "not_found") {
      return c.json({ error: "Skin not found" }, 404);
    }
    if (outcome.kind === "unavailable") {
      return c.json({ error: "Skin temporarily unavailable" }, 502);
    }
    return c.body(new Uint8Array(outcome.bytes), 200, {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/api/v1/server-health", (c) => {
    const parsedWindow = ServerHealthWindowSchema.safeParse(
      c.req.query("window"),
    );
    const window = parsedWindow.success ? parsedWindow.data : "24h";
    return c.json(deps.store.getServerHealth(window, nowFn()), 200);
  });

  registerTravelReadRoutes(app, deps.store, nowFn);
}

/**
 * Public read-only listener (`:7420`).
 * Never mounts `/api/staff/*` or `/api/v1/ingest`, and never includes `staff`
 * fields on directory rows.
 */
export function createPublicApp(deps: ReadAppDependencies): Hono {
  const app = new Hono();
  const metrics = deps.metrics ?? createStormStatsMetrics();
  const clientRoot = deps.clientRoot ?? DEFAULT_CLIENT_ROOT;
  const nowFn = deps.now ?? (() => new Date());

  attachErrorHandler(app, deps.reportError);
  attachRequestMetrics(app, metrics, "public");
  app.use("*", createStormStatsSecurityHeaders());

  registerObservabilityRoutes(app, deps.store, metrics);
  registerLiveMapLocateRoutes(app, {
    ...(deps.liveMapPresence === undefined
      ? {}
      : { liveMapPresence: deps.liveMapPresence }),
    ...(deps.liveMapHmacSecret === undefined
      ? {}
      : { liveMapHmacSecret: deps.liveMapHmacSecret }),
    ...(deps.allowDevCors === undefined
      ? {}
      : { allowDevCors: deps.allowDevCors }),
    now: nowFn,
  });
  registerV1ReadRoutes(app, deps, "public");

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  attachSpaStaticRoutes(app, clientRoot, "public");

  return app;
}

/**
 * Tailscale-only Staff Admin listener (`:7421`).
 * Serves all v1 read endpoints with `viewer.role = "staff"` (unaffected by
 * `publicEnabled`), plus `/api/staff/*` diagnostics and the SPA frontend.
 */
export function createStaffApp(deps: ReadAppDependencies): Hono {
  const app = new Hono();
  const metrics = deps.metrics ?? createStormStatsMetrics();
  const clientRoot = deps.clientRoot ?? DEFAULT_CLIENT_ROOT;
  const nowFn = deps.now ?? (() => new Date());

  attachErrorHandler(app, deps.reportError);
  attachRequestMetrics(app, metrics, "staff");
  app.use("*", createStormStatsSecurityHeaders());

  registerObservabilityRoutes(app, deps.store, metrics);
  registerV1ReadRoutes(app, deps, "staff");

  app.get("/api/staff/moderation", (c) =>
    c.json(deps.store.getModeration(), 200, { "Cache-Control": "no-store" }),
  );
  app.get("/api/staff/evidence/:event/chunks/:chunk", (c) => {
    const raw = c.req.param("chunk");
    const index = Number(raw);
    if (!/^(?:0|[1-9]\d*)$/u.test(raw) || !Number.isSafeInteger(index))
      return c.json({ error: "Not found" }, 404);
    const result = deps.store.getEvidenceChunk(c.req.param("event"), index);
    c.header("Cache-Control", "no-store");
    return result === null
      ? c.json({ error: "Not found" }, 404)
      : c.json(result, 200);
  });
  app.get("/api/staff/players/:id/moderation", (c) => {
    const result = deps.store.getModeration(c.req.param("id"));
    c.header("Cache-Control", "no-store");
    return result === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(result, 200);
  });

  registerTravelStaffRoutes(app, deps.store, nowFn);

  app.get("/api/staff/network", (c) =>
    c.json(deps.store.getStaffNetwork(nowFn()), 200),
  );

  app.get("/api/staff/bounces", (c) =>
    c.json(deps.store.getStaffBounces(nowFn()), 200),
  );

  app.get("/api/staff/query", (c) =>
    c.json(
      deps.store.getStaffQuery(
        { ...parseStaffIdentityFilters(c), ...parseStaffNumericFilters(c) },
        nowFn(),
      ),
      200,
    ),
  );

  app.get("/api/staff/players/:id", (c) => {
    const overlay = deps.store.getStaffPlayerOverlay(
      c.req.param("id"),
      nowFn(),
    );
    return overlay === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(overlay, 200);
  });

  app.get("/api/staff/players/:id/raw", (c) => {
    const raw = deps.store.getStaffPlayerRaw(c.req.param("id"), nowFn());
    return raw === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(raw, 200);
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  attachSpaStaticRoutes(app, clientRoot, "staff");

  return app;
}

/**
 * Internal cluster-only bearer-authenticated ingest listener (`:7422`).
 */
export function createIngestApp(deps: IngestAppDependencies): Hono {
  const app = new Hono();
  const metrics = deps.metrics ?? createStormStatsMetrics();
  const maxBytes = deps.maxBodyBytes ?? MAX_INGEST_BODY_BYTES;
  const nowFn = deps.now ?? (() => new Date());

  attachErrorHandler(app, deps.reportError);
  attachRequestMetrics(app, metrics, "ingest");

  app.get("/healthz", (c) => c.text("ok", 200));

  registerLiveMapPresenceIngestRoute(app, {
    ingestToken: deps.ingestToken,
    ingestEnabled: deps.ingestEnabled,
    maxBytes,
    ...(deps.liveMapPresence === undefined
      ? {}
      : { liveMapPresence: deps.liveMapPresence }),
    now: nowFn,
  });

  app.get("/api/v1/ingest/capabilities", (c) => {
    if (!verifyBearerToken(c.req.header("authorization"), deps.ingestToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ staffEvidence: true, staffStanding: true }, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/v1/ingest", async (c) => {
    const authorized = verifyBearerToken(
      c.req.header("authorization"),
      deps.ingestToken,
    );
    if (!authorized) {
      metrics.ingestBatchesTotal.inc({ result: "unauthorized" });
      return c.json({ error: "Unauthorized" }, 401);
    }

    if (!(await deps.ingestEnabled())) {
      metrics.ingestBatchesTotal.inc({ result: "disabled" });
      return c.json({ error: "Ingest temporarily disabled" }, 503);
    }

    const bodyResult = await readBoundedBodyText(c.req.raw, maxBytes);
    if (bodyResult.kind === "too_large") {
      metrics.ingestBatchesTotal.inc({ result: "too_large" });
      return c.json({ error: "Payload exceeds maximum size limit" }, 413);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyResult.text);
    } catch {
      metrics.ingestBatchesTotal.inc({ result: "invalid" });
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }

    const parsed = IngestBatchSchema.safeParse(rawJson);
    if (!parsed.success) {
      metrics.ingestBatchesTotal.inc({ result: "invalid" });
      const issues = parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      }));
      // The exporter retries a rejected batch unchanged, so one invalid item
      // stalls ingest until someone can see which field the contract refused.
      // Paths and messages only: payload values may carry player data.
      console.warn(
        JSON.stringify({
          msg: "storm-stats ingest batch rejected",
          issueCount: issues.length,
          issues: issues.slice(0, MAX_LOGGED_INGEST_ISSUES),
        }),
      );
      return c.json({ error: "Invalid ingest batch payload", issues }, 400);
    }

    const ack = deps.store.ingestBatch(parsed.data);
    metrics.ingestBatchesTotal.inc({ result: "accepted" });
    if (ack.acceptedEvents > 0) {
      metrics.ingestEventsTotal.inc(
        { outcome: "accepted" },
        ack.acceptedEvents,
      );
    }
    if (ack.duplicateEvents > 0) {
      metrics.ingestEventsTotal.inc(
        { outcome: "duplicate" },
        ack.duplicateEvents,
      );
    }
    metrics.playersTotal.set(deps.store.playerCount());

    return c.json(ack, 200);
  });

  app.all("*", (c) => c.json({ error: "Not found" }, 404));

  return app;
}
