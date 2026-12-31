/**
 * Non-tRPC GET routes that serve generated PNG charts for `<img src>` use in
 * the web app. Browsers can't attach a CSRF token to an image request, so
 * these are safe (read-only) GETs authorized purely by the `scout_session`
 * cookie + the same per-guild RBAC read permission the corresponding tRPC read
 * requires (`competitions:read` for leaderboards, `reports:read` for report
 * runs), resolved from the row's `serverId`. Using `assertGuildAdmin` here would
 * 403 every delegated Viewer/Manager whose tRPC read already succeeded.
 *
 *   GET /api/competition/{competitionId}/leaderboard.png
 *   GET /api/report/{reportId}/runs/{runId}.png
 */

import { asDiscordLinked } from "#src/database/identity/account.ts";
import type { DiscordLinkedUser } from "#src/lib/account-user.ts";
import { createContext } from "#src/trpc/context.ts";
import { resolveGuildPermissions } from "#src/trpc/guild-permission.ts";
import { prisma } from "#src/database/index.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { loadLeaderboardImage } from "#src/storage/s3-leaderboard-image.ts";
import { loadReportRunImage } from "#src/storage/s3-report-run.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("http-image-routes");

const COMPETITION_LEADERBOARD_RE =
  /^\/api\/competition\/(\d+)\/leaderboard\.png$/;
const REPORT_RUN_RE = /^\/api\/report\/(\d+)\/runs\/(\d+)\.png$/;

type Cors = Record<string, string>;

function pngResponse(bytes: Buffer, cors: Cors): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=300",
      ...cors,
    },
  });
}

function notFound(cors: Cors): Response {
  return new Response("Not Found", { status: 404, headers: cors });
}

async function serveCompetitionLeaderboardImage(
  user: DiscordLinkedUser,
  competitionId: number,
  cors: Cors,
): Promise<Response> {
  const competition = await unscopedPrisma.competition.findUnique({
    where: { id: competitionId },
    select: { serverId: true },
  });
  if (competition === null) {
    return notFound(cors);
  }
  const permissions = await resolveGuildPermissions(user, competition.serverId);
  if (permissions.cannot("competitions", "read")) {
    return new Response("Forbidden", { status: 403, headers: cors });
  }
  const image = await loadLeaderboardImage(competitionId);
  return image === null ? notFound(cors) : pngResponse(image, cors);
}

async function serveReportRunImage(
  user: DiscordLinkedUser,
  reportId: number,
  runId: number,
  cors: Cors,
): Promise<Response> {
  const run = await prisma.reportRun.findUnique({
    where: { id: runId },
    select: { reportId: true, serverId: true },
  });
  if (run?.reportId !== reportId) {
    return notFound(cors);
  }
  const permissions = await resolveGuildPermissions(user, run.serverId);
  if (permissions.cannot("reports", "read")) {
    return new Response("Forbidden", { status: 403, headers: cors });
  }
  const image = await loadReportRunImage(reportId, runId);
  return image === null ? notFound(cors) : pngResponse(image, cors);
}

/**
 * Returns a `Response` if `url` matches an image route, otherwise `null` so
 * the caller falls through to the next handler.
 */
export async function handleImageRoute(
  request: Request,
  url: URL,
  cors: Cors,
): Promise<Response | null> {
  if (url.pathname === "/api/summoner-icon") {
    return handleSummonerIcon(request, url, cors);
  }

  const competitionMatch = COMPETITION_LEADERBOARD_RE.exec(url.pathname);
  const reportRunMatch = REPORT_RUN_RE.exec(url.pathname);
  if (competitionMatch === null && reportRunMatch === null) {
    return null;
  }
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405, headers: cors });
  }

  const ctx = await createContext(request);
  if (ctx.user === null) {
    return new Response("Unauthorized", { status: 401, headers: cors });
  }

  // Both images are server data, read as a Discord member of that server.
  const viewer = asDiscordLinked(ctx.user);
  if (viewer === null) {
    return new Response("Forbidden", { status: 403, headers: cors });
  }

  try {
    if (competitionMatch !== null) {
      return await serveCompetitionLeaderboardImage(
        viewer,
        Number(competitionMatch[1]),
        cors,
      );
    }
    if (reportRunMatch !== null) {
      return await serveReportRunImage(
        viewer,
        Number(reportRunMatch[1]),
        Number(reportRunMatch[2]),
        cors,
      );
    }
    return null;
  } catch (error) {
    // resolveGuildPermissions throws TRPCError (FORBIDDEN / NOT_FOUND) for
    // non-members or guilds where Scout isn't installed. Don't leak which case.
    logger.warn("Image route authorization rejected:", error);
    return new Response("Forbidden", { status: 403, headers: cors });
  }
}

/** OP.GG static hosts we'll proxy summoner profile icons from. */
const ALLOWED_ICON_HOSTS = new Set(["opgg-static.akamaized.net"]);
const ICON_FETCH_TIMEOUT_MS = 5000;

/**
 * `GET /api/summoner-icon?u=<encoded url>` — proxy a League profile icon so the
 * browser never hotlinks OP.GG's CDN (referer/CORS, privacy). Session-gated and
 * strictly host-allowlisted (not an open proxy); only `image/*` is relayed.
 */
async function handleSummonerIcon(
  request: Request,
  url: URL,
  cors: Cors,
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405, headers: cors });
  }
  const ctx = await createContext(request);
  if (ctx.user === null) {
    return new Response("Unauthorized", { status: 401, headers: cors });
  }

  const raw = url.searchParams.get("u");
  if (raw === null) return notFound(cors);
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return notFound(cors);
  }
  if (
    target.protocol !== "https:" ||
    !ALLOWED_ICON_HOSTS.has(target.hostname)
  ) {
    return new Response("Forbidden", { status: 403, headers: cors });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, ICON_FETCH_TIMEOUT_MS);
  try {
    const upstream = await fetch(target.toString(), {
      signal: controller.signal,
    });
    if (!upstream.ok) return notFound(cors);
    const contentType = upstream.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) return notFound(cors);
    const bytes = await upstream.arrayBuffer();
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=86400",
        ...cors,
      },
    });
  } catch (error) {
    logger.warn("Summoner icon proxy failed:", error);
    return notFound(cors);
  } finally {
    clearTimeout(timer);
  }
}
