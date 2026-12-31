import {
  MergeClaimSchema,
  MergeMainCoverageRequestSchema,
  MergeTrainMainCoverageRequestSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainProgressSchema,
  MergeTrainResultSchema,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import { MergeError } from "#src/domain/scheduler.ts";
import type { MergeStore } from "#src/infrastructure/store.ts";

function hasWorkerCapability(context: Context, capability: string): boolean {
  const header = context.req.header("x-merge-capabilities");
  if (header === undefined) return false;
  return header
    .split(",")
    .map((entry) => entry.trim())
    .includes(capability);
}

async function parseBody<T>(
  context: Context,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    const result = schema.safeParse(await context.req.json<unknown>());
    if (!result.success) throw new MergeError("Invalid Merge request", 400);
    return result.data;
  } catch (error) {
    if (error instanceof MergeError) throw error;
    throw new MergeError("Invalid Merge request", 400);
  }
}

export function registerInternalTrainAndCoverageRoutes(
  app: Hono,
  store: MergeStore,
): void {
  app.post("/internal/v1/claim", async (context) =>
    context.json(
      await store.claim(
        await parseBody(context, MergeClaimSchema),
        hasWorkerCapability(context, "stale-main-proofs"),
      ),
    ),
  );
  app.post("/internal/v1/covered-main", async (context) =>
    context.json(
      await store.markCoveredByLaterMain(
        await parseBody(context, MergeMainCoverageRequestSchema),
      ),
    ),
  );
  app.post("/internal/v1/train/claim", async (context) => {
    const claim = await store.trainClaim(
      await parseBody(context, MergeClaimSchema),
      context.req.query("recordsLanding") === "1",
      context.req.query("refill") === "1",
      hasWorkerCapability(context, "stale-main-proofs"),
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
      ...(claim.staleMainProofs === undefined
        ? {}
        : { staleMainProofs: claim.staleMainProofs }),
    });
  });
  app.post("/internal/v1/train/covered-main", async (context) =>
    context.json(
      await store.markTrainCoveredByLaterMain(
        await parseBody(context, MergeTrainMainCoverageRequestSchema),
      ),
    ),
  );
  app.post("/internal/v1/train/progress", async (context) =>
    context.json(
      await store.trainProgress(
        await parseBody(context, MergeTrainProgressSchema),
      ),
    ),
  );
  app.post("/internal/v1/train/result", async (context) =>
    context.json(
      await store.trainResult(await parseBody(context, MergeTrainResultSchema)),
    ),
  );
  app.get("/internal/v1/trains", async (context) =>
    context.json(await store.listTrains()),
  );
}
