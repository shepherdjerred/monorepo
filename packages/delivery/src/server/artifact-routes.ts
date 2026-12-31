import type { Hono } from "hono";
import {
  AcquireUpstreamArtifactSchema,
  FindQualifiedArtifactSchema,
  LatestQualifiedArtifactQuerySchema,
  LatestRetainableArtifactQuerySchema,
} from "#shared/contract.ts";
import { EvaluateArtifactRetentionSchema } from "#shared/artifact-retention-contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Principal } from "#shared/contract.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { QualificationRequest } from "#infrastructure/qualification.ts";
import type { UpstreamFetch } from "#infrastructure/upstream-artifact.ts";
import type { RevisionCatalogReader } from "#infrastructure/acquisition/revision-catalog.ts";
import type { RetainableQualificationOutcome } from "./handlers/runtime-metrics.ts";
import { createRetainableQualifier } from "./qualification-routes.ts";

export type ArtifactRouteOptions = {
  repositoryId: number;
  transport: UpstreamFetch | undefined;
  /** The version catalog at an acquisition's own main revision (AI-396). */
  catalogAt: RevisionCatalogReader | undefined;
  qualifyBuild: (
    input: QualificationRequest,
  ) => Promise<RetainableQualificationOutcome>;
  recordRetainableQualification: (
    outcome: RetainableQualificationOutcome,
  ) => void;
};

export function createArtifactHandlers(
  delivery: Delivery,
  options: ArtifactRouteOptions,
) {
  return {
    latestQualified(rawQuery: unknown) {
      return delivery.latestQualifiedArtifact(
        LatestQualifiedArtifactQuerySchema.parse(rawQuery),
        options.repositoryId,
      );
    },
    latestRetainable(
      rawQuery: unknown,
      principal: Principal,
      requestId: string,
    ) {
      return delivery.latestRetainableArtifact(
        LatestRetainableArtifactQuerySchema.parse(rawQuery),
        options.repositoryId,
        createRetainableQualifier({
          qualifyInStore: (id, status, actor, reason) =>
            delivery.qualify(id, status, actor, reason),
          qualifyBuild: options.qualifyBuild,
          principal,
          requestId,
          recordOutcome: options.recordRetainableQualification,
        }),
      );
    },
    findQualified(rawQuery: unknown) {
      return delivery.findQualifiedArtifact(
        FindQualifiedArtifactSchema.parse(rawQuery),
        options.repositoryId,
      );
    },
    async acquireUpstream(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      const input = AcquireUpstreamArtifactSchema.parse(await readBody());
      // An acquisition's order key (B4) only means something inside the configured CI repository.
      if (
        input.pipeline !== undefined &&
        input.pipeline.repositoryId !== options.repositoryId
      )
        throw new DeliveryError(
          "INVALID",
          "Acquisition pipeline must belong to the configured CI repository",
        );
      return await delivery.acquireUpstreamArtifact(input, principal, {
        ...(options.transport === undefined
          ? {}
          : { transport: options.transport }),
        ...(options.catalogAt === undefined
          ? {}
          : { catalogAt: options.catalogAt }),
      });
    },
    /** A read carried in a body: the listing is too large for a query string. */
    async evaluateRetention(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "read");
      return await delivery.evaluateArtifactRetention(
        EvaluateArtifactRetentionSchema.parse(await readBody()),
      );
    },
  };
}
export type ArtifactHandlers = ReturnType<typeof createArtifactHandlers>;

export function registerArtifactRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: ArtifactHandlers) {
  app.get("/api/v1/artifacts/latest-qualified", async (c) =>
    c.json(await handlers.latestQualified(c.req.query())),
  );
  app.get("/api/v1/artifacts/latest-retainable", async (c) =>
    c.json(
      await handlers.latestRetainable(
        c.req.query(),
        c.get("principal"),
        c.get("requestId"),
      ),
    ),
  );
  app.get("/api/v1/artifacts/qualified-exact", async (c) =>
    c.json(await handlers.findQualified(c.req.query())),
  );
  app.post("/api/v1/artifacts/retention", async (c) =>
    c.json(
      await handlers.evaluateRetention(c.get("principal"), () => c.req.json()),
    ),
  );
  app.post("/api/v1/artifacts/upstream", async (c) =>
    c.json(
      await handlers.acquireUpstream(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
}
