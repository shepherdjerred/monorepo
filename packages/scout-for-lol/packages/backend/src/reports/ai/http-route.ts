import { TRPCError } from "@trpc/server";
import {
  type DiscordAccountId,
  ReportAiEditRequestSchema,
  ReportAiHttpErrorSchema,
  REPORT_AI_REQUEST_MAX_BYTES,
  type ReportAiEditRequest,
  type ReportAiQuotaSnapshot,
} from "@scout-for-lol/data";
import { isFeatureHardDisabled } from "#src/configuration/flags.ts";
import {
  assertWebCsrf,
  readWebCsrfContext,
  statusForTrpcError,
} from "#src/http/web-auth.ts";
import { createContext } from "#src/trpc/context.ts";
import { requireDiscordUser } from "#src/trpc/discord-link.ts";
import { resolveGuildPermissions } from "#src/trpc/guild-permission.ts";
import {
  durableReportAiQuotaStatus,
  reserveDurableReportAiRun,
  type ReportAiRateLimitIdentity,
} from "#src/temporal/durable-quota.ts";
import { getReportAiEditStatus } from "#src/reports/ai/status.ts";
import { readBodyWithinLimit } from "#src/utils/bounded-request-body.ts";
import { scoutReportAiRunsTotal } from "#src/metrics/reports/report-ai.ts";
import { createTemporalReportAiResponse } from "#src/reports/ai/temporal-runtime.ts";

const STREAM_PATH = "/api/reports/query-agent/stream";

export async function handleReportAiRoute(
  request: Request,
  url: URL,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  if (url.pathname !== STREAM_PATH) {
    return null;
  }

  if (isFeatureHardDisabled("ai_reports_enabled")) {
    return jsonError("Not found.", 404, corsHeaders);
  }

  if (request.method !== "POST") {
    return jsonError("Method not allowed.", 405, corsHeaders);
  }

  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (contentLength > REPORT_AI_REQUEST_MAX_BYTES) {
    return jsonError("Request body is too large.", 413, corsHeaders);
  }

  const body = await readBodyWithinLimit(request, REPORT_AI_REQUEST_MAX_BYTES);
  if (!body.ok) {
    return jsonError("Request body is too large.", 413, corsHeaders);
  }

  const parsedBody = parseRequestBody(body.text);
  if (!parsedBody.ok) {
    return jsonError(parsedBody.message, 400, corsHeaders);
  }

  const authResult = await authenticateReportAiRequest(
    request,
    parsedBody.input,
  );
  if (!authResult.ok) {
    return jsonError(authResult.message, authResult.status, corsHeaders);
  }

  const status = await getReportAiEditStatus({
    ...authResult.identity,
    flagUser: authResult.discordId,
  });
  if (!status.enabled) {
    scoutReportAiRunsTotal.inc({ status: "disabled" });
    return jsonError(
      status.disabledReason ?? "AI report editing is disabled.",
      403,
      corsHeaders,
      { quota: status.quota },
    );
  }

  const runId = globalThis.crypto.randomUUID();
  const durableRejection = await reserveDurableReportAiRun({
    id: runId,
    identity: authResult.identity,
    exempt: status.exempt,
    payload: JSON.stringify({
      edit: parsedBody.input,
      exempt: status.exempt,
    }),
  });
  if (durableRejection !== null) {
    scoutReportAiRunsTotal.inc({ status: "rate_limited" });
    const freshQuota = await durableReportAiQuotaStatus(authResult.identity, {
      exempt: status.exempt,
    });
    return jsonError(durableRejection.reason, 429, corsHeaders, {
      quota: freshQuota.quota,
      retryAfterSeconds: durableRejection.retryAfterSeconds,
    });
  }
  return createTemporalReportAiResponse({
    request,
    runId,
    edit: parsedBody.input,
    identity: authResult.identity,
    discordId: authResult.discordId,
    exempt: status.exempt,
    corsHeaders,
  });
}

type ParsedRequestBody =
  | { ok: true; input: ReportAiEditRequest }
  | { ok: false; message: string };

function parseRequestBody(bodyText: string): ParsedRequestBody {
  try {
    const raw: unknown = JSON.parse(bodyText);
    const parsed = ReportAiEditRequestSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, input: parsed.data }
      : { ok: false, message: parsed.error.message };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

type AuthResult =
  | {
      ok: true;
      identity: ReportAiRateLimitIdentity;
      discordId: DiscordAccountId;
    }
  | { ok: false; status: number; message: string };

async function authenticateReportAiRequest(
  request: Request,
  input: ReportAiEditRequest,
): Promise<AuthResult> {
  try {
    const ctx = await createContext(request);
    const web = readWebCsrfContext(ctx);
    assertWebCsrf(web.webSession);
    const user = requireDiscordUser(web.user);
    // The AI editor drafts/edits a report query and may preview existing
    // report-lake rows, so require both the draft and read capabilities. Using
    // assertGuildAdmin here would 403 every delegated Manager the query claims
    // can use the editor.
    const permissions = await resolveGuildPermissions(user, input.guildId);
    if (permissions.cannot("reports", "create")) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Missing permission reports:create",
      });
    }
    if (permissions.cannot("reports", "read")) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Missing permission reports:read",
      });
    }
    return {
      ok: true,
      identity: {
        guildId: input.guildId,
        userId: user.id,
      },
      discordId: user.discordId,
    };
  } catch (error) {
    if (error instanceof TRPCError) {
      return {
        ok: false,
        status: statusForTrpcError(error),
        message: error.message,
      };
    }
    return { ok: false, status: 500, message: errorMessage(error) };
  }
}

function jsonError(
  message: string,
  status: number,
  corsHeaders: Record<string, string>,
  options: {
    retryAfterSeconds?: number | null;
    quota?: ReportAiQuotaSnapshot[] | null;
  } = {},
): Response {
  return Response.json(
    ReportAiHttpErrorSchema.parse({
      error: message,
      retryAfterSeconds: options.retryAfterSeconds ?? null,
      quota: options.quota ?? null,
    }),
    {
      status,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    },
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
