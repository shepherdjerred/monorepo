/**
 * tRPC Context
 *
 * Creates the context for each tRPC request, including authentication state.
 */

import type { ScoutUserId } from "@scout-for-lol/domain/identity/brands.ts";
import { prisma } from "#src/database/index.ts";
import {
  toAccountUser,
  withDiscordIdentity,
} from "#src/database/identity/account.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import { createLogger } from "#src/logger.ts";
import { webSessionRejectedTotal } from "#src/metrics/platform/web.ts";
import type { User } from "#generated/prisma/client/index.js";
import { parseCookies } from "#src/trpc/auth-web-helpers.ts";
import { verifySession } from "#src/trpc/jwt.ts";

const logger = createLogger("trpc-context");

export const SESSION_COOKIE = "scout_session";
export const CSRF_COOKIE = "scout_csrf";
export const CSRF_HEADER = "x-csrf-token";

export type WebSession = {
  /** Session identity used to bind an account-link flow to the initiating login. */
  sessionId?: string | undefined;
  /** Encrypted, short-lived Riot linking cookie; never returned by a procedure. */
  riotLinkCookie?: string | undefined;
  /** The signed-in account, from the verified JWT `sub`. Not a Discord ID. */
  userId: ScoutUserId;
  /** Raw CSRF token value as carried by the scout_csrf cookie (used to validate header on mutations) */
  csrfToken: string | null;
  /** The Origin header from the request, if any */
  origin: string | null;
  /** The X-CSRF-Token header from the request, if any */
  csrfHeader: string | null;
  /** Client IP, best-effort */
  ipAddress: string | null;
  /** User-Agent, best-effort */
  userAgent: string | null;
};

export type Context = {
  /**
   * The authenticated account, from the web session cookie. `user.id` owns what
   * the person has in Scout; `user.discordId` is who they are on Discord and is
   * null until they link it.
   */
  user: AccountUser | null;
  /** The web session, if the request carried a valid scout_session cookie */
  webSession: WebSession | null;
  /**
   * Forwarded client IP, when the edge supplied one. Present for anonymous
   * callers too, so public endpoints can rate-limit per caller. NEVER used for
   * authorization — a client-supplied header is not an identity.
   */
  clientIp: string | null;
  /** Request ID for tracing */
  requestId: string;
};

/**
 * `User.lastSeenAt` is a DB-side activity marker (MAU/WAU without analytics).
 * One write per user per hour bounds the write amplification of running on
 * every authenticated request. The update repeats the hour predicate in the
 * database so concurrent requests cannot all pass a stale in-memory check.
 */
const LAST_SEEN_WRITE_INTERVAL_MS = 60 * 60 * 1000;

export async function recordUserSeen(
  user: Pick<User, "id" | "lastSeenAt">,
  db = prisma,
  now = new Date(),
): Promise<void> {
  if (
    user.lastSeenAt !== null &&
    now.getTime() - user.lastSeenAt.getTime() < LAST_SEEN_WRITE_INTERVAL_MS
  ) {
    return;
  }
  try {
    await db.user.updateMany({
      where: {
        id: user.id,
        OR: [
          { lastSeenAt: null },
          {
            lastSeenAt: {
              lte: new Date(now.getTime() - LAST_SEEN_WRITE_INTERVAL_MS),
            },
          },
        ],
      },
      data: { lastSeenAt: now },
    });
  } catch (error) {
    // Best-effort: an activity marker must never fail the request context.
    logger.warn("Failed to record user lastSeenAt", { error });
  }
}

/**
 * Create context from request
 */
export async function createContext(request: Request): Promise<Context> {
  const requestId = globalThis.crypto.randomUUID();

  let user: AccountUser | null = null;
  let webSession: WebSession | null = null;

  // Web session via signed cookie.
  //
  // The rejection reasons are separated because they mean very different
  // things: `absent` is ordinary anonymous traffic and dominates by design,
  // while a rise in `invalid` (bad signature) or `unknown_user` (a session for
  // a user we no longer have) points at a real problem.
  const cookies = parseCookies(request.headers.get("Cookie"));
  const sessionJwt = cookies.get(SESSION_COOKIE);
  if (sessionJwt === undefined || sessionJwt.length === 0) {
    webSessionRejectedTotal.inc({ reason: "absent" });
  } else {
    const claims = await verifySession(sessionJwt);
    if (claims === null) {
      // verifySession covers both a bad signature and an expired token.
      webSessionRejectedTotal.inc({ reason: "invalid" });
    } else {
      const dbUser = await prisma.user.findUnique({
        where: { id: claims.sub },
        include: withDiscordIdentity,
      });
      if (dbUser === null) {
        webSessionRejectedTotal.inc({ reason: "unknown_user" });
      } else {
        webSession = {
          sessionId: claims.jti,
          riotLinkCookie: cookies.get("scout_riot_link"),
          userId: claims.sub,
          csrfToken: cookies.get(CSRF_COOKIE) ?? null,
          origin: request.headers.get("Origin"),
          csrfHeader: request.headers.get(CSRF_HEADER),
          ipAddress:
            request.headers.get("CF-Connecting-IP") ??
            request.headers.get("X-Forwarded-For"),
          userAgent: request.headers.get("User-Agent"),
        };
        user ??= toAccountUser(dbUser);
        logger.debug(
          `Web session auth successful for ${dbUser.discordUsername}`,
          {
            requestId,
          },
        );
      }
    }
  }

  if (user !== null) {
    await recordUserSeen(user);
  }

  return {
    user,
    webSession,
    clientIp:
      request.headers.get("CF-Connecting-IP") ??
      request.headers.get("X-Forwarded-For"),
    requestId,
  };
}
