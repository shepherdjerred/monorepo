import { initTRPC, TRPCError } from "@trpc/server";
import {
  ActorInputSchema,
  DecideFindingInputSchema,
  AttackSurfaceMapInputSchema,
  AttackSurfaceMapSchema,
  ConnectPointsInputSchema,
  DeleteFindingInputSchema,
  DeleteLearningInputSchema,
  DeletePointInputSchema,
  DeleteProjectInputSchema,
  DeleteResultSchema,
  DeleteScanInputSchema,
  DeleteSubmoduleInputSchema,
  DisconnectPointsInputSchema,
  FindingDetailSchema,
  FindingSummarySchema,
  GetFindingInputSchema,
  GetPointInputSchema,
  GetProjectInputSchema,
  GetScanInputSchema,
  LearningSummarySchema,
  ListFindingsInputSchema,
  ListLearningsInputSchema,
  ListPointsInputSchema,
  ListScansInputSchema,
  ListSubmodulesInputSchema,
  LogScanInputSchema,
  MarkPointsStaleInputSchema,
  MarkPointsStaleResultSchema,
  PointConnectionSummarySchema,
  ProjectSummarySchema,
  ScanSummarySchema,
  SecurityPointDetailSchema,
  SecurityPointSummarySchema,
  SubmoduleSummarySchema,
  UpdateFindingInputSchema,
  UpsertFindingInputSchema,
  UpsertLearningInputSchema,
  UpsertPointsInputSchema,
  UpsertProjectInputSchema,
  UpsertSubmoduleInputSchema,
  type ActorInput,
} from "#shared/contract.ts";
import {
  RunRetentionInputSchema,
  RunRetentionResultSchema,
} from "#shared/retention-contract.ts";
import {
  FindingMentionsInputSchema,
  FindingMentionsResultSchema,
  ResolveFindingRefResultSchema,
} from "#shared/finding-ref.ts";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "#infrastructure/repository.ts";
import type { SecurityService } from "#server/service.ts";
import { effectiveActor } from "#server/viewer.ts";

export type SecurityContext = {
  readonly verifyOperator?: () => Promise<
    | { readonly login: string }
    | { readonly error: string; readonly status: 401 | 403 | 503 }
  >;
  readonly service: SecurityService;
  /** The tailnet human behind a browser request, when Hub's ingress named one. */
  readonly viewer: ActorInput | null;
};

const t = initTRPC.context<SecurityContext>().create();

/** Map domain/repository errors onto standard tRPC error codes. */
const procedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = result.error.cause;
  if (cause instanceof NotFoundError) {
    throw new TRPCError({ code: "NOT_FOUND", message: cause.message, cause });
  }
  if (cause instanceof ConflictError) {
    throw new TRPCError({ code: "CONFLICT", message: cause.message, cause });
  }
  if (cause instanceof ValidationError) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: cause.message,
      cause,
    });
  }
  return result;
});

function asViewer<T extends { actor: ActorInput }>(
  input: T,
  viewer: ActorInput | null,
): T {
  return { ...input, actor: effectiveActor(input.actor, viewer) };
}

function requireDecisionForSuppression(status: string | undefined) {
  if (status === "accepted_risk" || status === "false_positive")
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Use a verified Security decision to accept or dismiss a finding.",
    });
}

export const securityRouter = t.router({
  viewer: procedure
    .output(ActorInputSchema.nullable())
    .query(({ ctx }) => ctx.viewer),

  // Projects
  listProjects: procedure
    .output(ProjectSummarySchema.array())
    .query(({ ctx }) => ctx.service.listProjects()),
  getProject: procedure
    .input(GetProjectInputSchema)
    .output(ProjectSummarySchema)
    .query(({ ctx, input }) => ctx.service.getProject(input.slug)),
  upsertProject: procedure
    .input(UpsertProjectInputSchema)
    .output(ProjectSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.service.upsertProject(asViewer(input, ctx.viewer)),
    ),
  deleteProject: procedure
    .input(DeleteProjectInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deleteProject(asViewer(input, ctx.viewer)),
    ),

  // Submodules
  listSubmodules: procedure
    .input(ListSubmodulesInputSchema)
    .output(SubmoduleSummarySchema.array())
    .query(({ ctx, input }) => ctx.service.listSubmodules(input.projectSlug)),
  upsertSubmodule: procedure
    .input(UpsertSubmoduleInputSchema)
    .output(SubmoduleSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.service.upsertSubmodule(asViewer(input, ctx.viewer)),
    ),
  deleteSubmodule: procedure
    .input(DeleteSubmoduleInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deleteSubmodule(asViewer(input, ctx.viewer)),
    ),

  // Security points & connections
  listPoints: procedure
    .input(ListPointsInputSchema)
    .output(SecurityPointSummarySchema.array())
    .query(({ ctx, input }) => ctx.service.listPoints(input)),
  getPoint: procedure
    .input(GetPointInputSchema)
    .output(SecurityPointDetailSchema)
    .query(({ ctx, input }) => ctx.service.getPoint(input.id)),
  upsertPoints: procedure
    .input(UpsertPointsInputSchema)
    .output(SecurityPointSummarySchema.array())
    .mutation(({ ctx, input }) =>
      ctx.service.upsertPoints(asViewer(input, ctx.viewer)),
    ),
  markPointsStale: procedure
    .input(MarkPointsStaleInputSchema)
    .output(MarkPointsStaleResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.markPointsStale(asViewer(input, ctx.viewer)),
    ),
  deletePoint: procedure
    .input(DeletePointInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deletePoint(asViewer(input, ctx.viewer)),
    ),
  connectPoints: procedure
    .input(ConnectPointsInputSchema)
    .output(PointConnectionSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.service.connectPoints(asViewer(input, ctx.viewer)),
    ),
  disconnectPoints: procedure
    .input(DisconnectPointsInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.disconnectPoints(asViewer(input, ctx.viewer)),
    ),

  // Findings
  decideFinding: procedure
    .input(DecideFindingInputSchema)
    .output(FindingDetailSchema)
    .mutation(async ({ ctx, input }) => {
      if (ctx.verifyOperator === undefined)
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "Operator verification unavailable",
        });
      const verified = await ctx.verifyOperator();
      if ("error" in verified)
        throw new TRPCError({
          code:
            verified.status === 503
              ? "SERVICE_UNAVAILABLE"
              : verified.status === 401
                ? "UNAUTHORIZED"
                : "FORBIDDEN",
          message: verified.error,
        });
      return ctx.service.decideFinding(input, {
        kind: "human",
        key: "human:" + verified.login,
        name: verified.login,
      });
    }),
  listFindings: procedure
    .input(ListFindingsInputSchema.prefault({}))
    .output(FindingSummarySchema.array())
    .query(({ ctx, input }) => ctx.service.listFindings(input)),
  getFinding: procedure
    .input(GetFindingInputSchema)
    .output(FindingDetailSchema)
    .query(({ ctx, input }) => ctx.service.getFinding(input.ref)),
  resolveFindingRef: procedure
    .input(GetFindingInputSchema)
    .output(ResolveFindingRefResultSchema)
    .query(({ ctx, input }) => ctx.service.resolveFindingRef(input.ref)),
  findingMentions: procedure
    .input(FindingMentionsInputSchema)
    .output(FindingMentionsResultSchema)
    .query(({ ctx, input }) => ctx.service.findingMentions(input)),
  upsertFinding: procedure
    .input(UpsertFindingInputSchema)
    .output(FindingDetailSchema)
    .mutation(({ ctx, input }) => {
      requireDecisionForSuppression(input.status);
      return ctx.service.upsertFinding(asViewer(input, ctx.viewer));
    }),
  updateFinding: procedure
    .input(UpdateFindingInputSchema)
    .output(FindingDetailSchema)
    .mutation(({ ctx, input }) => {
      requireDecisionForSuppression(input.status);
      return ctx.service.updateFinding(asViewer(input, ctx.viewer));
    }),
  deleteFinding: procedure
    .input(DeleteFindingInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deleteFinding(asViewer(input, ctx.viewer)),
    ),

  // Scans
  listScans: procedure
    .input(ListScansInputSchema)
    .output(ScanSummarySchema.array())
    .query(({ ctx, input }) => ctx.service.listScans(input)),
  getScan: procedure
    .input(GetScanInputSchema)
    .output(ScanSummarySchema)
    .query(({ ctx, input }) => ctx.service.getScan(input.id)),
  logScan: procedure
    .input(LogScanInputSchema)
    .output(ScanSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.service.logScan(asViewer(input, ctx.viewer)),
    ),
  deleteScan: procedure
    .input(DeleteScanInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deleteScan(asViewer(input, ctx.viewer)),
    ),

  // Learnings
  listLearnings: procedure
    .input(ListLearningsInputSchema)
    .output(LearningSummarySchema.array())
    .query(({ ctx, input }) => ctx.service.listLearnings(input)),
  upsertLearning: procedure
    .input(UpsertLearningInputSchema)
    .output(LearningSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.service.upsertLearning(asViewer(input, ctx.viewer)),
    ),
  deleteLearning: procedure
    .input(DeleteLearningInputSchema)
    .output(DeleteResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.deleteLearning(asViewer(input, ctx.viewer)),
    ),

  // Attack surface map
  attackSurfaceMap: procedure
    .input(AttackSurfaceMapInputSchema)
    .output(AttackSurfaceMapSchema)
    .query(({ ctx, input }) => ctx.service.attackSurfaceMap(input.projectSlug)),

  // Retention
  runRetention: procedure
    .input(RunRetentionInputSchema)
    .output(RunRetentionResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.service.runRetention(asViewer(input, ctx.viewer)),
    ),
});

export type SecurityRouter = typeof securityRouter;
