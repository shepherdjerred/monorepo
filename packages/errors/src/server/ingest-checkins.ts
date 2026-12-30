import type { Context } from "hono";
import type { NormalizedSentryEvent } from "#domain/envelope-normalize.ts";
import { extractPublicKey } from "#domain/envelope.ts";
import type {
  IngestRateLimiter,
  RateLimitDecision,
} from "#domain/rate-limit.ts";
import { extractSelfTestProof } from "#domain/self-test.ts";
import { parsePositiveIntId } from "#infrastructure/repository-helpers.ts";
import type {
  ErrorsRepository,
  ProjectAuth,
} from "#infrastructure/repository-types.ts";
import type { ErrorsMetrics } from "#infrastructure/telemetry.ts";
import { IngestCheckInInputSchema } from "#shared/verification-contract.ts";

const INGEST_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Content-Encoding, X-Sentry-Auth, Authorization, Baggage, Sentry-Trace",
  "Access-Control-Expose-Headers": "X-Sentry-Rate-Limits, Retry-After",
  "Access-Control-Max-Age": "86400",
};

export function applyCorsHeaders(c: Context): void {
  for (const [key, value] of Object.entries(INGEST_CORS_HEADERS)) {
    c.header(key, value);
  }
}

export function extractClientIp(c: Context): string {
  const cfIp = c.req.header("CF-Connecting-IP")?.trim();
  if (cfIp !== undefined && cfIp.length > 0) {
    return cfIp;
  }
  const forwarded = c.req.header("X-Forwarded-For");
  if (forwarded !== undefined) {
    const first = forwarded.split(",")[0]?.trim();
    if (first !== undefined && first.length > 0) {
      return first;
    }
  }
  const realIp = c.req.header("X-Real-IP")?.trim();
  return realIp !== undefined && realIp.length > 0 ? realIp : "unknown";
}

export type IngestCheckInRuntime = {
  readonly repo: ErrorsRepository;
  readonly rateLimiter: IngestRateLimiter;
  readonly metrics: ErrorsMetrics;
};

export type IngestHelperFns = {
  readonly applyCorsHeaders: (c: Context) => void;
  readonly extractClientIp: (c: Context) => string;
  readonly requestCredentials: (c: Context) => {
    readonly sentryAuthHeader: string | undefined;
    readonly authorizationHeader: string | undefined;
    readonly querySentryKey: string | undefined;
  };
  readonly findProvenProject: (
    projectId: number,
    publicKey: string | null,
  ) => Promise<ProjectAuth | null>;
  readonly rateLimited: (c: Context, decision: RateLimitDecision) => Response;
};

export async function handleSyntheticTestEvent(
  c: Context,
  runtime: IngestCheckInRuntime,
  project: ProjectAuth,
  event: NormalizedSentryEvent,
): Promise<Response> {
  const proof = extractSelfTestProof(event);
  const verification = await runtime.repo.recordSelfTest({
    projectId: project.id,
    eventId: event.eventId,
    component: proof.component,
    release: proof.release,
    environment: proof.environment,
    receivedFields: proof.receivedFields,
    verifiedAt: event.timestamp,
  });
  runtime.metrics.ingestEventsTotal.inc({ status: "ignored" });
  return c.json(
    {
      id: event.eventId,
      syntheticTest: true,
      verified: verification !== null,
      verification,
    },
    200,
  );
}

export async function handleIngestCheckInPost(
  c: Context,
  runtime: IngestCheckInRuntime,
  helpers: IngestHelperFns,
): Promise<Response> {
  helpers.applyCorsHeaders(c);

  const projectId = parsePositiveIntId(c.req.param("projectId") ?? "");
  if (projectId === null) {
    return c.json({ error: "invalid_project_id" }, 400);
  }
  const publicKey = extractPublicKey(helpers.requestCredentials(c));
  const project = await helpers.findProvenProject(projectId, publicKey);
  if (project === null) {
    const error = publicKey === null ? "missing_public_key" : "unauthorized";
    return c.json({ error }, 401);
  }

  const rateDecision = runtime.rateLimiter.consume({
    projectId,
    ip: helpers.extractClientIp(c),
    nowMs: Date.now(),
  });
  if (!rateDecision.allowed) {
    return helpers.rateLimited(c, rateDecision);
  }

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "Request body must be valid JSON." }, 400);
  }
  const parsed = IngestCheckInInputSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      400,
    );
  }
  const saved = await runtime.repo.recordCheckIn({
    projectId: project.id,
    component: parsed.data.component,
    release: parsed.data.release,
    environment: parsed.data.environment,
    checkedInAt:
      parsed.data.checkedInAt === undefined
        ? undefined
        : new Date(parsed.data.checkedInAt),
  });
  return saved === null
    ? c.json({ error: "project_not_found" }, 404)
    : c.json(saved, 201);
}
