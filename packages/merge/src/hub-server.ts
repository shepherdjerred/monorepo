import { createHash, timingSafeEqual } from "node:crypto";
import {
  MergeBotRebaseCheckpointRequestSchema,
  MergeBotRetrySchema,
  MergeClaimSchema,
  MergeIdSchema,
  MergeMutationSchema,
  MergePriorityRequestSchema,
  MergeProducerSchema,
  type MergeProducer,
  MergeResultSchema,
  MergeSubmissionSchema,
  isRepairCandidate,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainIdSchema,
  MergeTrainProgressSchema,
  MergeTrainResultSchema,
  type MergeTrainConfig,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  reportRejectedMachine,
  reportRepeatingFailure,
  reportServerError,
} from "@shepherdjerred/bugsink-config/server";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { z } from "zod";
import { MergeError } from "./scheduler.ts";
import { renderMergeMetrics } from "./metrics.ts";
import { repairHints } from "./train/repair-hints.ts";
import { MergeStore } from "./store.ts";
import { readTiming } from "./timing.ts";
import { readActivity } from "./activity/activity.ts";

export type MergeServerOptions = {
  databaseUrl: string;
  workerToken: string;
  opsIngestToken?: string | undefined;
  producerTokens?: Partial<Record<MergeProducer, string>>;
  verifyOperator:
    | ((
        request: Request,
      ) => Promise<
        { login: string } | { status: 401 | 403 | 503; error: string }
      >)
    | undefined;
  activeIncident?: (id: string, pr: number) => Promise<boolean>;
  mainCiRed?: () => Promise<boolean>;
  trainConfig?: () => Promise<MergeTrainConfig>;
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new MergeError("Invalid Merge request", 400);
  return result.data;
}

async function body<T>(context: Context, schema: z.ZodType<T>) {
  const input = await context.req.json<unknown>().catch(() => null);
  return parse(schema, input);
}

const digest = (value: string) => createHash("sha256").update(value).digest();
function producerRoute(
  app: Hono,
  store: MergeStore,
  options: MergeServerOptions,
) {
  const credentials = MergeProducerSchema.options.flatMap((producer) => {
    const token = options.producerTokens?.[producer];
    if (token === undefined) return [];
    if (
      token === options.workerToken ||
      token.length < 32 ||
      Object.values(options.producerTokens ?? {}).filter(
        (value) => value === token,
      ).length !== 1
    )
      throw new Error("Merge producers require independent credentials");
    return [{ producer, expected: digest("Bearer " + token) }];
  });
  app.post("/internal/v1/submit", async (context) => {
    const presented = digest(context.req.header("authorization") ?? "");
    const auth = credentials.find(({ expected }) =>
      timingSafeEqual(expected, presented),
    );
    if (auth === undefined) {
      reportRefusedCaller("merge-producer-auth");
      return context.json({ error: "Merge producer credential required" }, 401);
    }
    const input = await body(context, MergeSubmissionSchema);
    if (input.mode !== "single" || input.incidentId !== undefined)
      return context.json(
        { error: "A producer may only submit a single routine PR" },
        403,
      );
    return context.json(
      await store.submit("producer:" + auth.producer, input, auth.producer),
    );
  });
}
function internalReadRoute(
  app: Hono,
  store: MergeStore,
  options: MergeServerOptions,
) {
  const allowed = [
    digest("Bearer " + z.string().min(32).parse(options.workerToken)),
    ...(options.opsIngestToken === undefined
      ? []
      : [digest("Bearer " + z.string().min(32).parse(options.opsIngestToken))]),
  ];
  app.get("/internal/v1/batches", async (context) => {
    const presented = digest(context.req.header("authorization") ?? "");
    const ok = allowed.some((expected) => timingSafeEqual(expected, presented));
    if (!ok) {
      reportRefusedCaller("merge-read-auth");
      return context.json({ error: "Merge internal credential required" }, 401);
    }
    const filter = parse(
      z.enum(["true", "false"]).optional(),
      context.req.query("needsAction"),
    );
    const includeHints = parse(
      z.enum(["true", "false"]).optional(),
      context.req.query("repairHints"),
    );
    const batches = await store.list(filter === "true");
    if (
      includeHints !== "true" ||
      filter === "true" ||
      !batches.items.some(isRepairCandidate)
    )
      return context.json(batches);
    // A failed secondary read must not hold up confirmed failure notices.
    const trains = await store.listTrains().catch((error: unknown) => {
      reportRepeatingFailure("merge_repair_hints_unavailable", error, {
        operation: "merge-repair-hints",
        service: "hub",
        module: "merge",
      });
      return null;
    });
    if (trains === null) return context.json(batches);
    return context.json({
      ...batches,
      repairHints: repairHints(batches.items, trains.items, Date.now()),
    });
  });
}

function reportRefusedCaller(operation: string): void {
  reportRejectedMachine({ operation, service: "hub", module: "merge" });
}

function authorizeWorker(app: Hono, workerToken: string) {
  const expected = digest("Bearer " + z.string().min(32).parse(workerToken));
  app.use("/internal/*", async (context, next) => {
    if (
      !timingSafeEqual(
        expected,
        digest(context.req.header("authorization") ?? ""),
      )
    ) {
      reportRefusedCaller("merge-worker-auth");
      return context.json({ error: "Merge worker credential required" }, 401);
    }
    return next();
  });
}

function register(app: Hono, store: MergeStore, options: MergeServerOptions) {
  app.onError((error, context) => {
    if (error instanceof MergeError)
      return context.json({ error: error.message }, error.status);
    reportServerError(error, {
      service: "hub",
      module: "merge",
      method: context.req.method,
      route: routePath(context),
    });
    // Never echo database diagnostics or provider input to an API client.
    console.error(
      JSON.stringify({ message: "merge_unavailable", error: error.name }),
    );
    return context.json({ error: "Merge unavailable" }, 503);
  });
  app.use("*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    return next();
  });
  app.use(
    "*",
    bodyLimit({
      maxSize: 24_000,
      onError: (context) =>
        context.json({ error: "Merge request too large" }, 413),
    }),
  );
  producerRoute(app, store, options);
  internalReadRoute(app, store, options);
  authorizeWorker(app, options.workerToken);
  app.get("/internal/v1/batches/:id", async (context) => {
    const id = parse(MergeIdSchema, context.req.param("id"));
    return context.json(await store.get(id));
  });
  app.post("/internal/v1/bot-rebase-checkpoint", async (context) =>
    context.json(
      await store.botRebaseCheckpoint(
        await body(context, MergeBotRebaseCheckpointRequestSchema),
      ),
    ),
  );
  app.post("/internal/v1/bot-retry", async (context) =>
    context.json(
      await store.botRetry(await body(context, MergeBotRetrySchema)),
    ),
  );
  app.post("/internal/v1/claim", async (context) =>
    context.json(await store.claim(await body(context, MergeClaimSchema))),
  );
  app.post("/internal/v1/result", async (context) =>
    context.json(await store.result(await body(context, MergeResultSchema))),
  );
  app.post("/internal/v1/train/claim", async (context) => {
    const claim = await store.trainClaim(
      await body(context, MergeClaimSchema),
      context.req.query("recordsLanding") === "1",
      context.req.query("refill") === "1",
    );
    // Work and results both use strict schemas. Old workers never ask for
    // optional fields, and old Hubs never grant them during a rolling upgrade.
    if (claim.work === null) return context.json(claim);
    const { work } = claim;
    return context.json({
      work: {
        ...work,
        ...(context.req.query("splitHints") === "1" && work.kind === "verify"
          ? { splitHintsEnabled: true }
          : {}),
        ...(context.req.query("evidence") === "1" &&
        (work.kind === "verify" ||
          work.kind === "land" ||
          work.kind === "reconcile")
          ? { evidenceEnabled: true }
          : {}),
      },
    });
  });
  app.post("/internal/v1/train/progress", async (context) =>
    context.json(
      await store.trainProgress(await body(context, MergeTrainProgressSchema)),
    ),
  );
  app.post("/internal/v1/train/result", async (context) =>
    context.json(
      await store.trainResult(await body(context, MergeTrainResultSchema)),
    ),
  );
  app.get("/internal/v1/trains", async (context) =>
    context.json(await store.listTrains()),
  );

  const operator = async (context: Context) => {
    const actor = await options.verifyOperator?.(context.req.raw);
    if (actor === undefined)
      return context.json({ error: "Operator verification unavailable" }, 503);
    if ("error" in actor)
      return context.json({ error: actor.error }, actor.status);
    return actor.login;
  };

  app.get("/v1", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    const filter = parse(
      z.enum(["true", "false"]).optional(),
      context.req.query("needsAction"),
    );
    return context.json(await store.list(filter === "true"));
  });
  app.get("/v1/activity", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    const batch = parse(MergeIdSchema.optional(), context.req.query("batch"));
    const config = await options.trainConfig?.();
    return context.json(
      await readActivity(store.database, config?.maxParallelTrains ?? 1, batch),
    );
  });
  app.get("/v1/trains", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    return context.json(await store.listTrains());
  });
  app.get("/v1/trains/:id", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    const id = parse(MergeTrainIdSchema, context.req.param("id"));
    return context.json(await store.getTrain(id));
  });
  app.get("/v1/:id", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    const id = parse(MergeIdSchema, context.req.param("id"));
    const after = parse(
      z
        .string()
        .regex(/^\d{1,10}$/u)
        .optional(),
      context.req.query("after"),
    );
    return context.json(
      after === undefined
        ? await store.get(id)
        : await store.wait(id, Number(after), context.req.raw.signal),
    );
  });
  app.get("/v1/:id/timing", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    return context.json(
      await readTiming(
        store.database,
        parse(MergeIdSchema, context.req.param("id")),
      ),
    );
  });
  app.post("/v1", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    return context.json(
      await store.submit(actor, await body(context, MergeSubmissionSchema)),
    );
  });
  app.post("/v1/:id/prioritize", async (context) => {
    const actor = await operator(context);
    if (typeof actor !== "string") return actor;
    return context.json(
      await store.prioritize(
        actor,
        parse(MergeIdSchema, context.req.param("id")),
        await body(context, MergePriorityRequestSchema),
      ),
    );
  });
  for (const operation of ["retry", "cancel"] as const) {
    app.post("/v1/:id/" + operation, async (context) => {
      const actor = await operator(context);
      if (typeof actor !== "string") return actor;
      const id = parse(MergeIdSchema, context.req.param("id"));
      return context.json(
        await store.update(
          actor,
          id,
          operation,
          await body(context, MergeMutationSchema),
        ),
      );
    });
  }
}

export function createMergeHubServer(options: MergeServerOptions) {
  const store = new MergeStore(
    options.databaseUrl,
    options.activeIncident ?? (() => Promise.resolve(false)),
    options.trainConfig,
    options.mainCiRed,
  );
  return {
    id: "merge",
    register: (app: Hono) => {
      register(app, store, options);
    },
    ready: async () => {
      try {
        await store.database`SELECT 1 FROM merge_queue LIMIT 1`;
        return true;
      } catch (error) {
        reportRepeatingFailure("merge_not_ready", error, {
          operation: "merge-ready",
          service: "hub",
          module: "merge",
        });
        return false;
      }
    },
    metrics: async () => renderMergeMetrics(await store.metricsSnapshot()),
    close: () => store.close(),
  };
}
