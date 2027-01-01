import { constantTimeEqual } from "@shepherdjerred/console-server";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { Hono, type Context } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { NormalizedSentryEvent } from "#domain/envelope-normalize.ts";
import {
  decompressEnvelopePayload,
  extractPublicKey,
  MalformedEnvelopeError,
  MAX_COMPRESSED_BYTES,
  PayloadTooLargeError,
  parseSentryEnvelope,
  type ParsedEnvelopeResult,
} from "#domain/envelope.ts";
import {
  createIngestRateLimiter,
  createUnprovenRequestGate,
  type IngestRateLimiter,
  type RateLimitDecision,
  type UnprovenRequestGate,
} from "#domain/rate-limit.ts";
import { isSyntheticTestEvent } from "#domain/self-test.ts";
import {
  applyCorsHeaders,
  extractClientIp,
  handleIngestCheckInPost,
  handleSyntheticTestEvent,
} from "#server/ingest-checkins.ts";
import { parsePositiveIntId } from "#infrastructure/repository-helpers.ts";
import type {
  ErrorsRepository,
  ProjectAuth,
} from "#infrastructure/repository-types.ts";
import {
  createErrorsMetrics,
  normalizeIgnoredItemType,
  traceRequest,
  type ErrorsMetrics,
} from "#infrastructure/telemetry.ts";

export type IngestAppDeps = {
  readonly repo: ErrorsRepository;
  readonly ingestEnabled?: (() => Promise<boolean>) | undefined;
  readonly rateLimiter?: IngestRateLimiter | undefined;
  readonly unprovenGate?: UnprovenRequestGate | undefined;
  readonly metrics?: ErrorsMetrics | undefined;
  readonly onOutboxQueued?: (() => void) | undefined;
};

function concatByteChunks(
  chunks: readonly Uint8Array[],
  totalBytes: number,
): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const part of chunks) {
    combined.set(part, cursor);
    cursor += part.byteLength;
  }
  return combined;
}

async function readBoundedRequestBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthRaw = request.headers.get("Content-Length")?.trim();
  if (
    contentLengthRaw !== undefined &&
    /^\d+$/u.test(contentLengthRaw) &&
    Number.parseInt(contentLengthRaw, 10) > maxBytes
  ) {
    throw new PayloadTooLargeError(
      "Content-Length exceeds 1 MiB envelope limit.",
    );
  }

  if (request.body === null) {
    return new Uint8Array(0);
  }

  const collected: Uint8Array[] = [];
  let seenBytes = 0;
  for await (const chunk of request.body) {
    seenBytes += chunk.byteLength;
    if (seenBytes > maxBytes) {
      throw new PayloadTooLargeError(
        "Compressed envelope payload exceeds 1 MiB limit.",
      );
    }
    collected.push(chunk);
  }

  return concatByteChunks(collected, seenBytes);
}

export type ResolvedIngestRuntime = {
  readonly repo: ErrorsRepository;
  readonly ingestEnabled: () => Promise<boolean>;
  readonly rateLimiter: IngestRateLimiter;
  readonly unprovenGate: UnprovenRequestGate;
  readonly metrics: ErrorsMetrics;
  readonly onOutboxQueued?: (() => void) | undefined;
};

export function resolveIngestRuntime(
  deps: IngestAppDeps,
): ResolvedIngestRuntime {
  return {
    repo: deps.repo,
    ingestEnabled: deps.ingestEnabled ?? (() => Promise.resolve(true)),
    rateLimiter: deps.rateLimiter ?? createIngestRateLimiter(),
    unprovenGate: deps.unprovenGate ?? createUnprovenRequestGate(),
    metrics: deps.metrics ?? createErrorsMetrics(),
    onOutboxQueued: deps.onOutboxQueued,
  };
}

export function handleEnvelopeOptions(c: Context): Response {
  applyCorsHeaders(c);
  return c.body(null, 204);
}

/** Where an SDK puts its key outside the envelope. */
function requestCredentials(c: Context) {
  return {
    sentryAuthHeader: c.req.header("X-Sentry-Auth"),
    authorizationHeader: c.req.header("Authorization"),
    querySentryKey: c.req.query("sentry_key"),
  };
}

async function findProvenProject(
  runtime: ResolvedIngestRuntime,
  projectId: number,
  publicKey: string | null,
): Promise<ProjectAuth | null> {
  if (publicKey === null) return null;
  const project = await runtime.repo.getProjectAuth(projectId);
  return project !== null && constantTimeEqual(project.publicKey, publicKey)
    ? project
    : null;
}

function rateLimited(c: Context, decision: RateLimitDecision): Response {
  c.header("Retry-After", String(decision.retryAfterSeconds));
  c.header("X-Sentry-Rate-Limits", decision.rateLimitHeader);
  return c.json({ error: "rate_limited" }, 429);
}

type DecodedEnvelope =
  | { readonly ok: true; readonly parsed: ParsedEnvelopeResult }
  | { readonly ok: false; readonly response: Response };

async function decodeIncomingEnvelope(
  c: Context,
  metrics: ErrorsMetrics,
): Promise<DecodedEnvelope> {
  try {
    const rawBytes = await readBoundedRequestBody(
      c.req.raw,
      MAX_COMPRESSED_BYTES,
    );
    const decompressed = decompressEnvelopePayload(
      rawBytes,
      c.req.header("Content-Encoding"),
    );
    const parsed = parseSentryEnvelope(decompressed, {
      ...requestCredentials(c),
      contentType: c.req.header("Content-Type"),
      now: new Date(),
    });
    return { ok: true, parsed };
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      metrics.ingestEventsTotal.inc({ status: "rejected" });
      return {
        ok: false,
        response: c.json({ error: "payload_too_large" }, 413),
      };
    }
    if (error instanceof MalformedEnvelopeError) {
      metrics.ingestEventsTotal.inc({ status: "rejected" });
      return {
        ok: false,
        response: c.json(
          { error: "malformed_envelope", detail: error.message },
          400,
        ),
      };
    }
    throw error;
  }
}

function handleNonEventEnvelope(
  c: Context,
  runtime: ResolvedIngestRuntime,
  project: ProjectAuth,
  parsedEnvelope: ParsedEnvelopeResult,
): Response {
  runtime.metrics.ingestEventsTotal.inc({ status: "ignored" });
  const ignoredTypes =
    parsedEnvelope.ignoredItemTypes.length === 0
      ? ["empty"]
      : parsedEnvelope.ignoredItemTypes;
  for (const itemType of ignoredTypes) {
    runtime.metrics.ingestIgnoredItemsTotal.inc({
      project: project.slug,
      item_type: normalizeIgnoredItemType(itemType),
    });
  }
  return c.json(
    { id: null, ignoredItemTypes: parsedEnvelope.ignoredItemTypes },
    200,
  );
}

/**
 * Proves the sender by the key in its envelope. The body must be read first, so
 * the gate for unproven requests bounds how often that happens.
 */
async function proveByEnvelope(
  c: Context,
  runtime: ResolvedIngestRuntime,
  projectId: number,
  ip: string,
): Promise<
  | {
      readonly ok: true;
      readonly project: ProjectAuth;
      readonly parsed: ParsedEnvelopeResult;
    }
  | { readonly ok: false; readonly response: Response }
> {
  const attempt = runtime.unprovenGate.take(ip, Date.now());
  if (!attempt.allowed) {
    runtime.metrics.ingestEventsTotal.inc({ status: "unauthorized" });
    return { ok: false, response: rateLimited(c, attempt) };
  }
  const decoded = await decodeIncomingEnvelope(c, runtime.metrics);
  if (!decoded.ok) return decoded;
  const { parsed } = decoded;
  const project = await findProvenProject(runtime, projectId, parsed.publicKey);
  if (project === null) {
    runtime.metrics.ingestEventsTotal.inc({ status: "unauthorized" });
    const error =
      parsed.publicKey === null ? "missing_public_key" : "unauthorized";
    return { ok: false, response: c.json({ error }, 401) };
  }
  runtime.unprovenGate.giveBack(ip);
  return { ok: true, project, parsed };
}

async function storeEvent(
  c: Context,
  runtime: ResolvedIngestRuntime,
  project: ProjectAuth,
  normalizedEvent: NormalizedSentryEvent,
): Promise<Response> {
  const outcome = await runtime.repo.ingestEvent({
    projectId: project.id,
    publicKey: project.publicKey,
    normalizedEvent,
  });

  if (outcome.status === "unauthorized") {
    runtime.metrics.ingestEventsTotal.inc({ status: "unauthorized" });
    return c.json({ error: "unauthorized" }, 401);
  }
  if (outcome.status === "duplicate") {
    runtime.metrics.ingestEventsTotal.inc({ status: "duplicate" });
    return c.json({ id: outcome.eventId, duplicate: true }, 200);
  }

  runtime.metrics.ingestEventsTotal.inc({ status: "accepted" });
  if (outcome.isNewIssue || outcome.regressed) {
    runtime.metrics.issueChangesTotal.inc({
      project: project.slug,
      change: outcome.isNewIssue ? "new" : "regressed",
    });
  }
  if (outcome.outboxId !== null && runtime.onOutboxQueued !== undefined) {
    runtime.onOutboxQueued();
  }
  return c.json({ id: outcome.eventId }, 200);
}

export async function handleEnvelopePost(
  c: Context,
  runtime: ResolvedIngestRuntime,
): Promise<Response> {
  applyCorsHeaders(c);

  if (!(await runtime.ingestEnabled())) {
    runtime.metrics.ingestEventsTotal.inc({ status: "disabled" });
    return c.json({ error: "ingest_disabled" }, 503);
  }

  const projectId = parsePositiveIntId(c.req.param("projectId") ?? "");
  if (projectId === null) {
    runtime.metrics.ingestEventsTotal.inc({ status: "rejected" });
    return c.json({ error: "invalid_project_id" }, 400);
  }

  const ip = extractClientIp(c);
  let project = await findProvenProject(
    runtime,
    projectId,
    extractPublicKey(requestCredentials(c)),
  );
  let parsed: ParsedEnvelopeResult | null = null;
  if (project === null) {
    const proof = await proveByEnvelope(c, runtime, projectId, ip);
    if (!proof.ok) return proof.response;
    ({ project, parsed } = proof);
  }

  const rateDecision = runtime.rateLimiter.consume({
    projectId,
    ip,
    nowMs: Date.now(),
  });
  if (!rateDecision.allowed) {
    runtime.metrics.ingestEventsTotal.inc({ status: "rate_limited" });
    return rateLimited(c, rateDecision);
  }

  if (parsed === null) {
    const decoded = await decodeIncomingEnvelope(c, runtime.metrics);
    if (!decoded.ok) return decoded.response;
    ({ parsed } = decoded);
  }
  if (parsed.event === null) {
    return handleNonEventEnvelope(c, runtime, project, parsed);
  }
  if (isSyntheticTestEvent(parsed.event)) {
    return handleSyntheticTestEvent(c, runtime, project, parsed.event);
  }

  return storeEvent(c, runtime, project, parsed.event);
}

export function handleCheckInPost(
  c: Context,
  runtime: ResolvedIngestRuntime,
): Promise<Response> {
  return handleIngestCheckInPost(c, runtime, {
    applyCorsHeaders,
    extractClientIp,
    requestCredentials,
    findProvenProject: (projectId, publicKey) =>
      findProvenProject(runtime, projectId, publicKey),
    rateLimited,
  });
}

export function createIngestApp(deps: IngestAppDeps): Hono {
  const app = new Hono();
  const runtime = resolveIngestRuntime(deps);

  app.use(secureHeaders());
  app.use(async (c, next) => {
    const route =
      c.req.path === "/healthz" ? "/healthz" : "/api/:projectId/envelope";
    await traceRequest(c.req.raw, route, next);
  });

  app.get("/healthz", (c) => c.text("ok", 200));

  app.options("/api/:projectId/envelope", (c) => handleEnvelopeOptions(c));
  app.options("/api/:projectId/envelope/", (c) => handleEnvelopeOptions(c));
  app.post("/api/:projectId/envelope", (c) => handleEnvelopePost(c, runtime));
  app.post("/api/:projectId/envelope/", (c) => handleEnvelopePost(c, runtime));
  app.options("/api/:projectId/check-ins", (c) => handleEnvelopeOptions(c));
  app.options("/api/:projectId/check-ins/", (c) => handleEnvelopeOptions(c));
  app.post("/api/:projectId/check-ins", (c) => handleCheckInPost(c, runtime));
  app.post("/api/:projectId/check-ins/", (c) => handleCheckInPost(c, runtime));

  app.all("*", (c) => c.json({ error: "not_found" }, 404));

  const logger = createLogger({ service: "errors", module: "ingest" });
  app.onError((error, c) => {
    runtime.metrics.ingestEventsTotal.inc({ status: "error" });
    logger.error("errors_ingest_request_failed", {
      path: c.req.path,
      error,
    });
    return c.json({ error: "internal_server_error" }, 500);
  });

  return app;
}
