import { reportConsoleError } from "@shepherdjerred/console-server";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagValueKeyIssue } from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import {
  FlagsEvaluateInputSchema,
  type FlagsEvaluateInput,
  type FlagsEvaluateRead,
  type FlagsEvaluationContext,
  type FlagsSnapshotRead,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import type { Env, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { ZodError } from "zod";
import {
  classifyFlagsRoute,
  type FlagsMetrics,
  type FlagsSurface,
} from "./metrics.ts";
import type { FlagsRepository } from "./repository.ts";
import type { FlagsUsageTracker } from "./usage.ts";

/** REST's ETag, `"<revision>"`; anything else never matches. */
const ETAG = /^"(0|[1-9]\d*)"$/u;

export function deploymentId(catalog: string, stage: string): string {
  return `${catalog}/${stage}`;
}

function etag(revision: number): string {
  return `"${String(revision)}"`;
}

/** The revision an `If-None-Match` names, when it is one of our ETags. */
function knownRevisionOf(header: string | undefined): number | undefined {
  const match = header === undefined ? null : ETAG.exec(header);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HTTPException(400, { message: "request body is not JSON" });
  }
}

export function attachErrorHandler<E extends Env>(app: Hono<E>): void {
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof ZodError) {
      return c.json({ error: "invalid request" }, 400);
    }
    reportConsoleError(error, {
      service: "flags",
      method: c.req.method,
      route: routePath(c),
    });
    console.error(
      JSON.stringify({
        level: "error",
        message: "flags request failed",
        service: "flags",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return c.json({ error: "internal error" }, 500);
  });
}

/**
 * The snapshot and evaluate handlers both surfaces share: REST
 * (`GET …/snapshot`, `POST /v1/evaluate`) and tRPC (`evaluation.snapshot`,
 * `evaluation.evaluate`). `usage` is passed only on the evaluation listener:
 * its reads are consumers', while management-port reads come from tooling.
 * Only stored deployments and live keys are recorded, so unauthenticated
 * requests cannot grow the tracker.
 */
export async function readSnapshot(
  store: FlagsRepository,
  id: string,
  knownRevision: number | undefined,
  usage?: FlagsUsageTracker,
): Promise<FlagsSnapshotRead> {
  const read = await store.recovery.run(() =>
    loadSnapshot(store, id, knownRevision),
  );
  // Counted once, after any repeat of the read.
  if (read.kind !== "unknown-deployment") {
    usage?.recordFetch(id, read.kind === "snapshot" ? 200 : 304);
  }
  return read;
}

async function loadSnapshot(
  store: FlagsRepository,
  id: string,
  knownRevision: number | undefined,
): Promise<FlagsSnapshotRead> {
  const revision = await store.revision(id);
  if (revision === undefined) return { kind: "unknown-deployment" };
  // A matching revision never loads the flags.
  if (knownRevision === revision) return { kind: "not-modified", revision };
  const document = await store.document(id);
  if (document === undefined) return { kind: "unknown-deployment" };
  return {
    kind: "snapshot",
    deployment: document.id,
    revision: document.revision,
    flags: document.flags,
  };
}

export async function readEvaluation(
  store: FlagsRepository,
  input: FlagsEvaluateInput,
  usage?: FlagsUsageTracker,
): Promise<FlagsEvaluateRead> {
  const evaluated = await store.recovery.run(() =>
    store.evaluate(input.deployment, input.key, input.context ?? {}),
  );
  if (evaluated.kind !== "unknown-deployment" && evaluated.kind !== "missing") {
    usage?.recordEvaluation(input.deployment, input.key);
  }
  return evaluated;
}

/**
 * Snapshot and evaluate routes, on the handlers tRPC shares
 * (`evaluation.ts`). `usage` is passed only by the evaluation app.
 */
export function registerEvaluationRoutes<E extends Env>(
  app: Hono<E>,
  store: FlagsRepository,
  usage?: FlagsUsageTracker,
): void {
  app.get("/v1/deployments/:catalog/:stage/snapshot", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    const read = await readSnapshot(
      store,
      id,
      knownRevisionOf(c.req.header("if-none-match")),
      usage,
    );
    switch (read.kind) {
      case "unknown-deployment": {
        return c.json({ error: "unknown deployment" }, 404);
      }
      case "not-modified": {
        c.header("ETag", etag(read.revision));
        return c.body(null, 304);
      }
      case "snapshot": {
        c.header("ETag", etag(read.revision));
        return c.json({
          deployment: read.deployment,
          revision: read.revision,
          flags: read.flags,
        });
      }
    }
  });

  app.post("/v1/evaluate", async (c) => {
    // The same input schema as tRPC's `evaluation.evaluate`.
    const body = FlagsEvaluateInputSchema.parse(await readBody(c.req.raw));
    const evaluated = await readEvaluation(store, body, usage);
    switch (evaluated.kind) {
      case "unknown-deployment": {
        return c.json({ error: "unknown deployment" }, 404);
      }
      case "missing": {
        return c.json({ error: "FLAG_NOT_FOUND" }, 404);
      }
      case "type-mismatch":
      case "invalid": {
        return c.json({ error: evaluated.message }, 400);
      }
      case "value": {
        return c.json({ enabled: evaluated.value });
      }
    }
  });
}

/** Counts REST requests; tRPC procedures count themselves (`evaluation.ts`). */
export function attachRequestMetrics<E extends Env>(
  app: Hono<E>,
  path: string,
  metrics: FlagsMetrics,
  surface: FlagsSurface,
): void {
  app.use(path, async (c, next) => {
    await next();
    if (c.req.path === "/trpc" || c.req.path.startsWith("/trpc/")) return;
    metrics.recordRequest(
      surface,
      "rest",
      classifyFlagsRoute(surface, c.req.path),
      c.res.status,
    );
  });
}

export function writeFailure(
  c: { json: (body: unknown, status?: number) => Response },
  failure:
    | {
        kind: "conflict";
        document: { revision: number; flags: readonly FlagValue[] };
      }
    | { kind: "unknown-deployment" }
    | { kind: "duplicate-key"; key: string }
    | { kind: "invalid-values"; issues: readonly FlagValueKeyIssue[] },
): Response {
  if (failure.kind === "invalid-values") {
    return c.json(
      { error: "invalid flag values", issues: failure.issues },
      400,
    );
  }
  if (failure.kind === "conflict") {
    return c.json(
      {
        error: "revision conflict",
        revision: failure.document.revision,
        flags: failure.document.flags,
      },
      409,
    );
  }
  return failure.kind === "duplicate-key"
    ? c.json({ error: `duplicate flag key: ${failure.key}` }, 400)
    : c.json({ error: "unknown deployment" }, 404);
}

/** The tRPC context the evaluation procedures read, for one request. */
export function evaluationContext(input: {
  readonly store: FlagsRepository;
  readonly request: Request;
  readonly surface: FlagsSurface;
  readonly metrics: FlagsMetrics;
  readonly usage?: FlagsUsageTracker;
}): FlagsEvaluationContext["evaluation"] {
  const { store, usage } = input;
  return {
    credentialed: input.request.headers.get("authorization") !== null,
    snapshot: (id, knownRevision) =>
      readSnapshot(store, id, knownRevision, usage),
    evaluate: (body) => readEvaluation(store, body, usage),
    observe: (procedure, status) => {
      input.metrics.recordRequest(input.surface, "trpc", procedure, status);
    },
  };
}
