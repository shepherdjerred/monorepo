import { Hono } from "hono";
import { etag } from "hono/etag";
import { registerAcquisitionRoutes } from "./media/acquisition-routes.ts";
import { registerEditionCommandRoutes } from "./media/edition-routes.ts";
import {
  registerInteractiveSearchRoutes,
  type InteractiveSearchPort,
} from "./media/interactive-search-routes.ts";
import {
  registerIssueRoutes,
  type MediaIssuesPort,
} from "./media/issue-routes.ts";
import { registerVariantRoutes } from "./media/variant-routes.ts";
import { mediaRequestContext } from "./http/request-context.ts";
import { registerAuthRateLimits } from "./http/rate-limit.ts";
import { mediaRequestBodyLimit } from "./request-body-limit.ts";
import { registerNotificationActions } from "./notification-actions.ts";
import {
  registerSubtitleReplaceRoutes,
  type SubtitleReplacementPort,
} from "./media/subtitle-replace-routes.ts";
import { deleteCookie, setCookie } from "hono/cookie";
import { mediaSecurityHeaders } from "./static/security-headers.ts";
import { canonicalMediaHtmlOrigin } from "./static/canonical-origin.ts";
import { registerAdminRoutes, type AdminApplication } from "./admin-routes.ts";
import { registerPlexRoutes, type PlexAdministration } from "./plex-routes.ts";
import {
  registerLibraryScanRoutes,
  type LibraryScanAdministration,
} from "./library-scan-routes.ts";
import type { SystemAdministration } from "#infrastructure/system/service.ts";
import {
  registerNumberingRoutes,
  type NumberingAdministration,
} from "./numbering-routes.ts";
import type { MediaActor } from "#application/auth.ts";
import { z } from "zod";
import type { MediaAuth } from "#application/media-auth.ts";
import { MediaError } from "#application/errors.ts";
import { registerCapacityRoutes } from "./capacity-routes.ts";
import {
  registerPlexEventRoutes,
  type PlexEventRouteDependencies,
} from "./plex-events/routes.ts";
import type { CapacityAdministration } from "#infrastructure/capacity/service.ts";
import type {
  CatalogApplication,
  CatalogVariantSuggestionsPort,
  MediaApplication,
} from "#application/ports.ts";
import { CreateRequestSchema } from "#shared/contract.ts";
import type { PlaybackHistoryApplication } from "#application/playback-ports.ts";
import {
  registerPlaybackRoutes,
  registerPlexHistoricalViewRoutes,
} from "./household/playback.ts";
import {
  registerWatchHistoryRoutes,
  type WatchHistoryRoutesService,
} from "./household/watch-history.ts";
import { registerCalendarRoutes } from "./household/calendar.ts";
import { registerRemovalHistoryRoutes } from "./household/removals.ts";
import type { PrismaCalendarApplication } from "#infrastructure/library/views/calendar.ts";
import type { PrismaRemovalHistoryApplication } from "#infrastructure/library/views/removals.ts";
import { registerLibraryRoutes } from "./household/library.ts";
import { registerDownloadsRoute, requestsGuard } from "./household/switches.ts";
import { registerArtworkRoutes } from "./household/artwork.ts";
import { registerCatalogRoutes } from "./catalog/routes.ts";
import type { PrismaLibraryApplication } from "#infrastructure/library/views/library.ts";
import {
  registerRequestInterestRoutes,
  type RequestInterestApplication,
} from "./household/interests.ts";
import { registerQualityGuideRoutes } from "./quality-guide/routes.ts";
import { IdempotencyKeySchema } from "#infrastructure/commands.ts";
import {
  parseInput,
  readJson,
  readCookie,
  CancelSchema,
  RestrictSchema,
  mediaErrorResponse,
} from "./validation.ts";
import { registerQualityProfileRoutes } from "./quality-profile-routes.ts";
import { registerActivityRoute } from "./household/activity.ts";
import type { NotificationApplication } from "#application/notification-ports.ts";
import { UpdateNotificationPreferencesSchema } from "#shared/notifications/preferences.ts";

export type MediaAppDependencies = Parameters<typeof mediaRequestContext>[0] & {
  auth: Pick<
    MediaAuth,
    "start" | "poll" | "authenticate" | "verifyCsrf" | "logout"
  >;
  media: MediaApplication;
  playback?: PlaybackHistoryApplication;
  plexHistory?: Parameters<typeof registerPlexHistoricalViewRoutes>[1];
  watchHistory?: WatchHistoryRoutesService;
  calendar?: Pick<PrismaCalendarApplication, "list">;
  removalHistory?: Pick<PrismaRemovalHistoryApplication, "list">;
  library?: Pick<PrismaLibraryApplication, "list">;
  artwork?: Parameters<typeof registerArtworkRoutes>[1];
  requestInterests?: RequestInterestApplication;
  qualityGuide?: Parameters<typeof registerQualityGuideRoutes>[1];
  catalog: CatalogApplication;
  variantSuggestions?: CatalogVariantSuggestionsPort;
  notifications: NotificationApplication;
  admin: AdminApplication;
  capacityAdmin: CapacityAdministration;
  plexEvents: PlexEventRouteDependencies;
  plexAdmin: PlexAdministration;
  libraryScan?: LibraryScanAdministration;
  systemAdmin?: SystemAdministration;
  numberingAdmin: NumberingAdministration;
  subtitleReplace: SubtitleReplacementPort;
  interactiveSearch?: InteractiveSearchPort;
  issues?: MediaIssuesPort;
  publicOrigin: string;
  authRateLimitClock?: () => number;
  requestsEnabled: () => Promise<boolean>;
  downloadsEnabled: () => Promise<boolean>;
};

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/** A page opens with this read, and drops what it cached when access changed. */
const ME = "/api/v1/me";
type MediaHono = Hono<{ Variables: { actor: MediaActor; requestId: string } }>;
function registerConditionalJsonCache(app: MediaHono) {
  const weakEtag = etag({ weak: true });
  for (const route of [
    "/api/v1/catalog/discover",
    "/api/v1/catalog/:kind/:id",
    "/api/v1/playback/statistics",
    "/api/v1/admin/quality-guide/formats",
  ]) {
    app.get(route, weakEtag, async (c, next) => {
      await next();
      if (!c.res.ok) return;
      c.header("Cache-Control", "private, no-cache");
      c.header("Vary", "Cookie");
    });
  }
}
function registerOptionalReadRoutes(
  app: MediaHono,
  dependencies: MediaAppDependencies,
) {
  registerConditionalJsonCache(app);
  if (dependencies.playback !== undefined)
    registerPlaybackRoutes(app, dependencies.playback);
  if (dependencies.plexHistory !== undefined)
    registerPlexHistoricalViewRoutes(app, dependencies.plexHistory);
  if (dependencies.watchHistory !== undefined)
    registerWatchHistoryRoutes(app, dependencies.watchHistory);
  if (dependencies.calendar !== undefined)
    registerCalendarRoutes(app, dependencies.calendar);
  if (dependencies.removalHistory !== undefined)
    registerRemovalHistoryRoutes(app, dependencies.removalHistory);
  if (dependencies.library !== undefined)
    registerLibraryRoutes(app, dependencies.library);
  if (dependencies.artwork !== undefined)
    registerArtworkRoutes(app, dependencies.artwork);
  if (dependencies.requestInterests !== undefined)
    registerRequestInterestRoutes(app, dependencies.requestInterests);
  if (dependencies.qualityGuide !== undefined)
    registerQualityGuideRoutes(app, dependencies.qualityGuide);
  if (dependencies.interactiveSearch !== undefined)
    registerInteractiveSearchRoutes(app, dependencies.interactiveSearch);
  if (dependencies.issues !== undefined)
    registerIssueRoutes(app, dependencies.issues);
}

export function createMediaApp(dependencies: MediaAppDependencies) {
  const app: MediaHono = new Hono();
  const origin = new URL(dependencies.publicOrigin).origin;
  const secure = origin.startsWith("https:");
  const sessionName = secure ? "__Host-media-session" : "media-session";
  const loginName = secure ? "__Host-media-login" : "media-login";
  const csrfName = secure ? "__Host-media-csrf" : "media-csrf";
  const cookie = {
    secure,
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
  } satisfies Parameters<typeof setCookie>[3];
  app.use(mediaSecurityHeaders(origin), canonicalMediaHtmlOrigin(origin));
  app.use(mediaRequestBodyLimit);
  app.use(mediaRequestContext(dependencies));
  app.onError(mediaErrorResponse(dependencies.onError));
  app.get("/health", (c) => c.json({ status: "ok" }));
  registerPlexEventRoutes(app, dependencies.plexEvents, dependencies.onError);

  app.use("/api/*", async (c, next) => {
    if (!READS.has(c.req.method) && c.req.header("Origin") !== origin)
      throw new MediaError(
        "origin_rejected",
        "Request origin is not allowed",
        403,
      );
    await next();
  });
  const { authRateLimitClock } = dependencies;
  registerAuthRateLimits(app, authRateLimitClock);
  app.post("/api/v1/auth/plex/start", async (c) => {
    const login = await dependencies.auth.start();
    setCookie(c, loginName, login.browserToken, {
      ...cookie,
      expires: new Date(login.expiresAt),
    });
    return c.json(
      {
        id: login.id,
        authorizationUrl: login.authorizationUrl,
        expiresAt: login.expiresAt,
      },
      201,
    );
  });
  // Polling changes session state, so it is POST and checks the browser origin.
  app.post("/api/v1/auth/plex/poll/:id", async (c) => {
    const result = await dependencies.auth.poll(
      c.req.param("id"),
      readCookie(c.req.raw, loginName) ?? "",
    );
    if (!result) return c.json({ status: "pending" }, 202);
    setCookie(c, sessionName, result.sessionToken, {
      ...cookie,
      expires: result.expiresAt,
    });
    setCookie(c, csrfName, result.csrfToken, {
      ...cookie,
      httpOnly: false,
      expires: result.expiresAt,
    });
    deleteCookie(c, loginName, cookie);
    return c.json({
      status: "authenticated",
      user: result.actor,
      csrfToken: result.csrfToken,
    });
  });

  app.use("/api/*", async (c, next) => {
    const isRead = READS.has(c.req.method);
    const session = await dependencies.auth.authenticate(
      readCookie(c.req.raw, sessionName),
      {
        shareAccessCheck: isRead && c.req.path !== ME,
        cacheSession: isRead && c.req.path.startsWith("/api/v1/artwork/"),
      },
    );
    c.set("actor", session.actor);
    if (!READS.has(c.req.method))
      dependencies.auth.verifyCsrf(
        c.req.header("X-CSRF-Token"),
        session.csrfHash,
      );
    await next();
  });
  app.get(ME, (c) => c.json(c.get("actor")));
  registerDownloadsRoute(app, dependencies.downloadsEnabled);
  registerOptionalReadRoutes(app, dependencies);
  registerCapacityRoutes(app, dependencies.capacityAdmin);
  app.post("/api/v1/auth/logout", async (c) => {
    await dependencies.auth.logout(readCookie(c.req.raw, sessionName) ?? "");
    deleteCookie(c, sessionName, cookie);
    deleteCookie(c, csrfName, { ...cookie, httpOnly: false });
    c.header("Clear-Site-Data", '"cache"');
    return c.body(null, 204);
  });
  const requireRequestsEnabled = requestsGuard(() =>
    dependencies.requestsEnabled(),
  );
  registerCatalogRoutes(app, dependencies.catalog, requireRequestsEnabled);
  registerVariantRoutes(app, dependencies);
  app.get("/api/v1/requests", async (c) =>
    c.json(await dependencies.media.listRequests(c.get("actor"))),
  );
  app.post("/api/v1/requests", async (c) => {
    await requireRequestsEnabled();
    const input = parseInput(CreateRequestSchema, await readJson(c.req.raw));
    if (
      input.requesterUserId !== undefined &&
      input.requesterUserId !== c.get("actor").id
    )
      await dependencies.plexAdmin.refreshProfileAccess(
        c.get("actor"),
        input.requesterUserId,
      );
    return c.json(
      await dependencies.media.createRequest(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        input,
      ),
      202,
    );
  });
  app.post("/api/v1/requests/:id/cancel", async (c) => {
    const input = parseInput(CancelSchema, await readJson(c.req.raw));
    return c.json(
      await dependencies.media.cancelRequest(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        c.req.param("id"),
        input.expectedVersion,
      ),
    );
  });
  app.get("/api/v1/media/:id", async (c) =>
    c.json(
      await dependencies.media.getMedia(c.get("actor"), c.req.param("id")),
    ),
  );
  app.get("/api/v1/media/:id/children", async (c) => {
    const detail = await dependencies.media.getMedia(
      c.get("actor"),
      c.req.param("id"),
    );
    return c.json(detail.children);
  });
  registerAcquisitionRoutes(app, dependencies.media, requireRequestsEnabled);
  registerEditionCommandRoutes(app, dependencies.media, {
    requireRequestsEnabled,
    refreshProfileAccess: (a, u) =>
      dependencies.plexAdmin.refreshProfileAccess(a, u),
  });
  registerActivityRoute(app, dependencies.media);
  app.get("/api/v1/removals", async (c) =>
    c.json(await dependencies.media.removals(c.get("actor"))),
  );
  app.get("/api/v1/notifications", async (c) =>
    c.json(await dependencies.media.notifications(c.get("actor"))),
  );
  registerQualityProfileRoutes(app, dependencies.media);
  app.get("/api/v1/admin/users", async (c) =>
    c.json(await dependencies.media.listUsers(c.get("actor"))),
  );
  app.patch("/api/v1/admin/users/:id", async (c) => {
    const input = parseInput(RestrictSchema, await readJson(c.req.raw));
    return c.json(
      await dependencies.media.restrictUser(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        c.req.param("id"),
        input,
      ),
    );
  });
  app.get("/api/v1/notifications/preferences", async (c) =>
    c.json(await dependencies.notifications.preferences(c.get("actor"))),
  );
  app.put("/api/v1/notifications/preferences", async (c) =>
    c.json(
      await dependencies.notifications.updatePreferences(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        parseInput(
          UpdateNotificationPreferencesSchema,
          await readJson(c.req.raw),
        ),
      ),
    ),
  );
  app.post("/api/v1/notifications/email", async (c) => {
    const input = parseInput(
      z.object({ email: z.email() }).strict(),
      await readJson(c.req.raw),
    );
    return c.json(
      await dependencies.notifications.requestEmailVerification(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        input.email,
      ),
      202,
    );
  });
  app.post("/api/v1/notifications/email/verify", async (c) => {
    const input = parseInput(
      z.object({ token: z.string().min(32).max(200) }).strict(),
      await readJson(c.req.raw),
    );
    return c.json(
      await dependencies.notifications.verifyEmail(c.get("actor"), input.token),
    );
  });
  registerAdminRoutes(app, dependencies.admin, dependencies.systemAdmin);
  registerNotificationActions(app, dependencies.notifications);
  registerPlexRoutes(app, dependencies.plexAdmin);
  registerLibraryScanRoutes(app, dependencies.libraryScan);
  registerNumberingRoutes(app, dependencies.numberingAdmin);
  registerSubtitleReplaceRoutes(app, dependencies.subtitleReplace);
  app.notFound((c) =>
    c.json(
      { error: { code: "not_found", message: "Endpoint does not exist" } },
      404,
    ),
  );
  return app;
}
