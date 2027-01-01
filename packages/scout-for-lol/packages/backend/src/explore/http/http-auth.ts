import type { ScoutUserId } from "@scout-for-lol/data";
import * as Sentry from "@sentry/bun";
import { TRPCError } from "@trpc/server";
import { assertExploreViewer } from "#src/explore/access.ts";
import {
  assertWebCsrf,
  readWebCsrfContext,
  statusForTrpcError,
} from "#src/http/web-auth.ts";
import { createLogger } from "#src/logger.ts";
import { createContext } from "#src/trpc/context.ts";

/**
 * Who is allowed to watch an explore turn over HTTP.
 *
 * The SSE endpoint sits outside tRPC but has to enforce the same three things
 * its procedures do — a signed session, a matching CSRF token from the
 * expected origin, and the explore allowlist — so this reuses the tRPC context
 * rather than reimplementing any of them.
 */

const logger = createLogger("explore-http-auth");

export type ExploreAuthResult =
  | { ok: true; userId: ScoutUserId }
  | { ok: false; status: number; message: string };

export async function authenticateExploreRequest(
  request: Request,
): Promise<ExploreAuthResult> {
  try {
    const ctx = await createContext(request);
    const web = readWebCsrfContext(ctx, "Sign in to use explore.");
    assertWebCsrf(web.webSession);
    const viewer = await assertExploreViewer(web.user);
    return { ok: true, userId: viewer.accountId };
  } catch (error) {
    if (error instanceof TRPCError) {
      return {
        ok: false,
        status: statusForTrpcError(error),
        message: error.message,
      };
    }
    // A TRPCError describes what the caller got wrong and is safe to repeat.
    // Anything else is a fault on our side, so it is logged and reported
    // rather than written into the response body.
    logger.error("Explore authentication failed", errorMessage(error));
    Sentry.captureException(error, { tags: { source: "explore-auth" } });
    return {
      ok: false,
      status: 500,
      message: "Could not verify this request.",
    };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
