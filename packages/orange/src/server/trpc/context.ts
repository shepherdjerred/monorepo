import { initTRPC, TRPCError } from "@trpc/server";
import { z } from "zod";
import type {
  HnBehaviorConfig,
  ResolvedRuntimeSecrets,
} from "@shepherdjerred/orange/config.ts";
import type { Categorizer } from "@shepherdjerred/orange/server/categorizer/service.ts";
import type { OrangeServerAnalytics } from "@shepherdjerred/orange/server/analytics.ts";
import {
  HnProxyError,
  type HnProxy,
  type HnProxyErrorCode,
} from "@shepherdjerred/orange/server/hn-proxy/types.ts";
import type { HnUpstream } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type {
  AccountRecord,
  HnStore,
  SessionRecord,
} from "@shepherdjerred/orange/server/store-types.ts";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";

export const SESSION_COOKIE_NAME = "orange_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export type HnTrpcDeps = {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
  readonly proxy: HnProxy;
  readonly behavior: HnBehaviorConfig;
  readonly secrets: ResolvedRuntimeSecrets;
  readonly analytics: OrangeServerAnalytics;
  readonly categorizer: Categorizer;
};

export type HnViewer = {
  readonly account: AccountRecord;
  readonly session: SessionRecord;
};

export type HnTrpcContext = {
  readonly viewer: HnViewer | null;
  readonly clientIp: string;
  readonly userAgent: string | null;
  readonly setSessionCookie: (rawToken: string, maxAgeSeconds: number) => void;
  readonly clearSessionCookie: () => void;
};

const HnProxyErrorCauseSchema = z.object({
  hnCode: z.enum([
    "HN_INVALID_CREDENTIALS",
    "HN_SESSION_EXPIRED",
    "HN_RATE_LIMITED",
    "HN_CAPTCHA_REQUIRED",
    "HN_ACTION_UNAVAILABLE",
    "HN_UPSTREAM_ERROR",
  ]),
  fallbackUrl: z.string().optional(),
  retryAfterSeconds: z.number().optional(),
});

export type HnProxyErrorCause = z.infer<typeof HnProxyErrorCauseSchema>;

export const trpc = initTRPC.context<HnTrpcContext>().create({
  errorFormatter: ({ shape, error }) => {
    const parsedHn = HnProxyErrorCauseSchema.safeParse(error.cause);
    return {
      ...shape,
      data: {
        ...shape.data,
        hnError: parsedHn.success ? parsedHn.data : null,
        zodError:
          error.cause instanceof z.ZodError
            ? z.flattenError(error.cause)
            : null,
      },
    };
  },
});

export const internalTrpc = initTRPC.context<Record<string, never>>().create();

export const publicProcedure = trpc.procedure;

export const authedProcedure = trpc.procedure.use(({ ctx, next }) => {
  if (ctx.viewer === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in with a Hacker News account to continue",
    });
  }
  return next({
    ctx: {
      ...ctx,
      viewer: ctx.viewer,
    },
  });
});

const PROXY_CODE_TO_TRPC: Readonly<
  Record<HnProxyErrorCode, TRPCError["code"]>
> = {
  HN_INVALID_CREDENTIALS: "UNAUTHORIZED",
  HN_SESSION_EXPIRED: "UNAUTHORIZED",
  HN_RATE_LIMITED: "TOO_MANY_REQUESTS",
  HN_CAPTCHA_REQUIRED: "PRECONDITION_FAILED",
  HN_ACTION_UNAVAILABLE: "BAD_REQUEST",
  HN_UPSTREAM_ERROR: "BAD_GATEWAY",
};

export function mapProxyErrorToTrpc(error: HnProxyError): TRPCError {
  const cause: HnProxyErrorCause = {
    hnCode: error.code,
    ...(error.fallbackUrl === undefined
      ? {}
      : { fallbackUrl: error.fallbackUrl }),
    ...(error.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: error.retryAfterSeconds }),
  };
  return new TRPCError({
    code: PROXY_CODE_TO_TRPC[error.code],
    message: error.message,
    cause,
  });
}

export async function runProxyCall<T>(
  deps: HnTrpcDeps,
  accountId: string | null,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HnProxyError) {
      if (accountId !== null && error.code === "HN_SESSION_EXPIRED") {
        await deps.store.markHnSessionValid(accountId, false);
      }
      throw mapProxyErrorToTrpc(error);
    }
    throw error;
  }
}

export async function buildViewerState(
  account: AccountRecord | null,
  behavior: HnBehaviorConfig,
): Promise<ViewerState> {
  const [
    loginEnabled,
    writesEnabled,
    categorizationEnabled,
    customCategoriesEnabled,
  ] = await Promise.all([
    behavior.loginEnabled(),
    behavior.writesEnabled(),
    behavior.categorizationEnabled(),
    behavior.customCategoriesEnabled(),
  ]);
  return {
    authenticated: account !== null,
    account:
      account === null
        ? null
        : {
            id: account.id,
            hnUsername: account.hnUsername,
            hnSessionValid: account.hnSessionValid,
            hnKarma: account.hnKarma,
            hnSyncedAt: account.hnSyncedAt?.toISOString() ?? null,
            preferences: account.preferences,
          },
    flags: {
      loginEnabled,
      writesEnabled,
      categorizationEnabled,
      customCategoriesEnabled,
    },
  };
}

export function formatSetCookieHeader(input: {
  readonly name: string;
  readonly value: string;
  readonly maxAgeSeconds: number;
  readonly secure: boolean;
}): string {
  const parts = [
    `${input.name}=${input.value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${String(input.maxAgeSeconds)}`,
  ];
  if (input.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}
