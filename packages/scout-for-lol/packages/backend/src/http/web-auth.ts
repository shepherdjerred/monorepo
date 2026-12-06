import { TRPCError } from "@trpc/server";
import type { Context } from "#src/trpc/context.ts";
import { assertWebCsrf as verifyWebCsrf } from "#src/trpc/trpc.ts";

export function assertWebCsrf(
  webSession: NonNullable<Context["webSession"]>,
): void {
  verifyWebCsrf(webSession);
}

type WebCsrfContext = {
  user: NonNullable<Context["user"]>;
  webSession: NonNullable<Context["webSession"]>;
};

export function readWebCsrfContext(
  ctx: Context,
  unauthorizedMessage = "Web session required — sign in at /app/login",
): WebCsrfContext {
  if (ctx.webSession === null || ctx.user === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: unauthorizedMessage,
    });
  }
  return { user: ctx.user, webSession: ctx.webSession };
}

const STATUS_BY_TRPC_CODE: Partial<Record<TRPCError["code"], number>> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  TOO_MANY_REQUESTS: 429,
  SERVICE_UNAVAILABLE: 503,
};

export function statusForTrpcError(error: TRPCError): number {
  return STATUS_BY_TRPC_CODE[error.code] ?? 500;
}
