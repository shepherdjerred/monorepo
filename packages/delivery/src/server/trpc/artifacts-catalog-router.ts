import type { z } from "zod";
import type {
  AcquireUpstreamArtifact,
  FindQualifiedArtifactSchema,
  LatestQualifiedArtifactQuery,
  LatestRetainableArtifactQuery,
  PipelineDefinition,
  RegisterEnvironmentInput,
} from "#shared/contract.ts";
import type { EvaluateArtifactRetention } from "#shared/artifact-retention-contract.ts";
import type { ReconcileMainCatalogRequest } from "#shared/model/route-contract.ts";
import type { CatalogDocumentRequest } from "#shared/model/routes-client.ts";
import type { ArtifactHandlers } from "#server/artifact-routes.ts";
import type { OwnershipHandler } from "#server/ownership-route.ts";
import type { QualificationHandlers } from "#server/qualification-routes.ts";
import type { RegistrationHandlers } from "#server/registration-routes.ts";
import { readProcedure, router, writeProcedure } from "#server/browser/trpc.ts";
import { ById, body, ofBody, segment } from "./helpers.ts";

export function artifactsRouter(handlers: ArtifactHandlers) {
  return router({
    /** `GET /artifacts/latest-qualified` */
    latestQualified: readProcedure
      .input(body<LatestQualifiedArtifactQuery>())
      .query(({ input }) => handlers.latestQualified(input)),
    /** `GET /artifacts/latest-retainable` */
    latestRetainable: readProcedure
      .input(body<LatestRetainableArtifactQuery>())
      .query(({ ctx, input }) =>
        handlers.latestRetainable(input, ctx.principal, ctx.requestId),
      ),
    /** `GET /artifacts/qualified-exact` */
    findQualified: readProcedure
      .input(body<z.input<typeof FindQualifiedArtifactSchema>>())
      .query(({ input }) => handlers.findQualified(input)),
    /** `POST /artifacts/upstream` */
    acquireUpstream: writeProcedure
      .input(body<AcquireUpstreamArtifact>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/artifacts/upstream");
        return handlers.acquireUpstream(ctx.principal, ofBody(input));
      }),
    /** `POST /artifacts/retention` */
    evaluateRetention: writeProcedure
      .input(body<EvaluateArtifactRetention>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/artifacts/retention");
        return handlers.evaluateRetention(ctx.principal, ofBody(input));
      }),
  });
}

export function registrationsRouter(handlers: RegistrationHandlers) {
  return router({
    /** `POST /pipelines` */
    pipeline: writeProcedure
      .input(body<{ id: string; definition: PipelineDefinition }>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/pipelines");
        return handlers.registerPipeline(ctx.principal, ofBody(input));
      }),
    /** `POST /environments` */
    environment: writeProcedure
      .input(body<RegisterEnvironmentInput>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/environments");
        return handlers.registerEnvironment(ctx.principal, ofBody(input));
      }),
  });
}

export function catalogRouter(handlers: RegistrationHandlers) {
  return router({
    /** `POST /catalog/reconcile` */
    reconcile: writeProcedure
      .input(body<CatalogDocumentRequest>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/catalog/reconcile");
        return handlers.reconcileCatalog(ctx.principal, ofBody(input));
      }),
    /** `POST /catalog/reconcile-main` */
    reconcileMain: writeProcedure
      .input(body<ReconcileMainCatalogRequest>())
      .mutation(async ({ ctx, input }) => {
        await ctx.writable("/api/v1/catalog/reconcile-main");
        return handlers.reconcileMainCatalog(ctx.principal, ofBody(input));
      }),
    /** `GET /catalog` */
    state: readProcedure.query(({ ctx }) => handlers.catalog(ctx.principal)),
  });
}

export function qualificationRouter(handlers: QualificationHandlers) {
  return router({
    /** `POST /qualification/reconcile-references` */
    reconcileReferences: writeProcedure.mutation(async ({ ctx }) => {
      await ctx.writable("/api/v1/qualification/reconcile-references");
      return handlers.reconcileReferences(ctx.principal);
    }),
    /** `GET /qualification/pending` */
    pending: readProcedure.query(({ ctx }) => handlers.pending(ctx.principal)),
    /** `POST /builds/:id/qualify` */
    qualifyBuild: writeProcedure
      .input(ById)
      .mutation(async ({ ctx, input }) => {
        await ctx.writable(`/api/v1/builds/${segment(input.id)}/qualify`);
        return handlers.qualifyBuild(ctx.principal, input.id, ctx.requestId);
      }),
  });
}

export function ownershipRouter(readHandoverContext: OwnershipHandler) {
  return router({
    /** `GET /ownership-handover-context` */
    handoverContext: readProcedure.query(({ ctx }) =>
      readHandoverContext(ctx.principal),
    ),
  });
}
