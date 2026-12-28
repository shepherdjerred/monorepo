import { initTRPC, TRPCError, type TRPC_ERROR_CODE_KEY } from "@trpc/server";
import { z } from "zod";

import {
  AlertNotFoundError,
  type AlertService,
} from "#application/alert-service";
import type { DigestService } from "#application/ops-digest-service";
import {
  DigestInProgressError,
  DigestMailerUnconfiguredError,
  DigestSendError,
  ServiceNotFoundError,
  SnapshotUnavailableError,
  UpstreamUnavailableError,
} from "#application/ops-errors";
import type { OpsService } from "#application/ops-service";
import type { ReportService } from "#application/reports/report-service";
import { hasBearer } from "#server/bearer";
import type { ChangeBus } from "#server/change-bus";
import type { CiDashboardHandlers } from "#server/ci-dashboard-routes";
import { InvestigateError } from "./investigate/tempo.ts";
import type { InvestigateHandlers } from "#server/investigate-routes";
import type { Metrics } from "#server/metrics";
import {
  PromotionProxyError,
  type PromotionHandlers,
} from "#server/promotion-routes";
import type { SearchHandlers } from "#server/search-routes";
import type { OpsError } from "#shared/ops-schema";

export type TRPCContext = {
  readonly service: AlertService;
  readonly changes: ChangeBus;
  readonly ops: OpsService;
  readonly digests: DigestService;
  readonly reports: ReportService;
  readonly metrics: Metrics;
  readonly opsIngestToken: string;
  readonly ciDashboard?: CiDashboardHandlers | undefined;
  readonly hubGraphsEnabled: () => Promise<boolean>;
  readonly renovateGroupingEnabled: () => Promise<boolean>;
  readonly investigate: InvestigateHandlers;
  readonly promotion: PromotionHandlers;
  readonly search: SearchHandlers;
  readonly request: Request;
};

const OPS_ERROR_CODES: readonly {
  readonly type: abstract new (...args: never[]) => Error;
  readonly trpcCode: TRPC_ERROR_CODE_KEY;
  readonly opsCode: OpsError["code"];
}[] = [
  {
    type: SnapshotUnavailableError,
    trpcCode: "SERVICE_UNAVAILABLE",
    opsCode: "snapshot_unavailable",
  },
  {
    type: ServiceNotFoundError,
    trpcCode: "NOT_FOUND",
    opsCode: "service_not_found",
  },
  {
    type: UpstreamUnavailableError,
    trpcCode: "BAD_GATEWAY",
    opsCode: "upstream_unavailable",
  },
  {
    type: DigestInProgressError,
    trpcCode: "CONFLICT",
    opsCode: "digest_in_progress",
  },
  {
    type: DigestMailerUnconfiguredError,
    trpcCode: "SERVICE_UNAVAILABLE",
    opsCode: "digest_mailer_unconfigured",
  },
  {
    type: DigestSendError,
    trpcCode: "BAD_GATEWAY",
    opsCode: "digest_send_failed",
  },
];

function opsCodeOf(cause: unknown): OpsError["code"] | undefined {
  if (!(cause instanceof Error)) return undefined;
  return OPS_ERROR_CODES.find(({ type }) => cause instanceof type)?.opsCode;
}

function httpStatusToTrpcCode(status: number): TRPC_ERROR_CODE_KEY {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 405:
      return "METHOD_NOT_SUPPORTED";
    case 409:
      return "CONFLICT";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 422:
      return "UNPROCESSABLE_CONTENT";
    case 429:
      return "TOO_MANY_REQUESTS";
    case 499:
      return "CLIENT_CLOSED_REQUEST";
    case 502:
      return "BAD_GATEWAY";
    case 503:
      return "SERVICE_UNAVAILABLE";
    default:
      return "INTERNAL_SERVER_ERROR";
  }
}

export const t = initTRPC.context<TRPCContext>().create({
  errorFormatter: ({ shape, error }) => {
    const opsCode = opsCodeOf(error.cause);
    return {
      ...shape,
      data: {
        ...shape.data,
        ...(opsCode === undefined ? {} : { opsCode }),
        zodError:
          error.cause instanceof z.ZodError
            ? z.flattenError(error.cause)
            : null,
      },
    };
  },
  sse: {
    ping: { enabled: true, intervalMs: 15_000 },
    client: { reconnectAfterInactivityMs: 30_000 },
  },
});

export const publicProcedure = t.procedure.use(
  async ({ ctx, path, type, next }) => {
    if (type === "subscription") {
      ctx.metrics.increment("alert_dashboard_trpc_requests_total", {
        procedure: path,
        type,
        result: "started",
      });
      return next();
    }
    const result = await next();
    ctx.metrics.increment("alert_dashboard_trpc_requests_total", {
      procedure: path,
      type,
      result: result.ok ? "ok" : result.error.code,
    });
    return result;
  },
);

function hasIngestBearer(ctx: TRPCContext): boolean {
  return hasBearer(
    ctx.request.headers.get("authorization") ?? undefined,
    ctx.opsIngestToken,
    "trpc-ingest-auth",
  );
}

export const bearerProcedure = publicProcedure.use(async ({ ctx, next }) => {
  if (!hasIngestBearer(ctx)) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
  }
  return next();
});

export const opsIngestProcedure = publicProcedure.use(async ({ ctx, next }) => {
  if (!hasIngestBearer(ctx)) {
    ctx.metrics.increment("alert_dashboard_ops_ingest_total", {
      result: "unauthorized",
    });
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
  }
  const result = await next();
  if (!result.ok) {
    ctx.metrics.increment("alert_dashboard_ops_ingest_total", {
      result: "rejected",
    });
  }
  return result;
});

export const reportIngestProcedure = publicProcedure.use(
  async ({ ctx, next }) => {
    if (!hasIngestBearer(ctx)) {
      ctx.metrics.increment("alert_dashboard_report_ingest_total", {
        result: "unauthorized",
      });
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
    }
    const result = await next();
    if (!result.ok) {
      ctx.metrics.increment("alert_dashboard_report_ingest_total", {
        result: "rejected",
      });
    }
    return result;
  },
);

export async function translate<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof AlertNotFoundError) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: error.message,
        cause: error,
      });
    }
    if (error instanceof Error) {
      const opsMatch = OPS_ERROR_CODES.find(
        ({ type }) => error instanceof type,
      );
      if (opsMatch !== undefined) {
        throw new TRPCError({
          code: opsMatch.trpcCode,
          message: error.message,
          cause: error,
        });
      }
    }
    if (error instanceof InvestigateError) {
      throw new TRPCError({
        code: httpStatusToTrpcCode(error.status),
        message: error.message,
        cause: error,
      });
    }
    if (error instanceof PromotionProxyError) {
      throw new TRPCError({
        code: httpStatusToTrpcCode(error.status),
        message: error.message,
        cause: error,
      });
    }
    throw error;
  }
}

export function requireCiDashboard(ctx: TRPCContext): CiDashboardHandlers {
  if (ctx.ciDashboard === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
  }
  return ctx.ciDashboard;
}
