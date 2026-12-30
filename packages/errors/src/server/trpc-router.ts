import {
  createConsoleTRPC,
  type ConsoleIdentity,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError, type TRPC_ERROR_CODE_KEY } from "@trpc/server";
import {
  AdminOperationError,
  linkTrackerIssue,
  requireTrackerClient,
  updateIssueState,
  type AdminApiDeps,
  type AdminFailureKind,
} from "#server/admin-operations.ts";
import {
  BulkUpdateIssuesInputSchema,
  BulkUpdateIssuesResponseSchema,
  CreateProjectInputSchema,
  CreateReleaseInputSchema,
  CreateTrackerIssueRequestSchema,
  CreateTrackerIssueResponseSchema,
  IdInputSchema,
  IssueDetailSchema,
  IssueEventsInputSchema,
  IssueListQuerySchema,
  IssueListResponseSchema,
  OpsSummaryResponseSchema,
  OverviewResponseSchema,
  ProjectListResponseSchema,
  ProjectRefInputSchema,
  ProjectSummarySchema,
  ReleaseItemSchema,
  ReleaseListInputSchema,
  ReleaseListResponseSchema,
  RetentionPolicyInputSchema,
  RetentionPolicyResponseSchema,
  StacktraceResponseSchema,
  UpdateIssueStateRequestSchema,
  UpdateProjectRequestSchema,
  type Viewer,
} from "#shared/contract.ts";
import {
  EventDetailSchema,
  EventListResponseSchema,
} from "#shared/event-contract.ts";
import {
  IssueMentionsInputSchema,
  IssueMentionsResponseSchema,
} from "#shared/mentions-contract.ts";

/** The scope the machine token carries; every mutation needs it. */
export const ERRORS_WRITE_SCOPE = "errors:write";

export type ErrorsTRPCContext = ConsoleTRPCContext & {
  readonly deps: AdminApiDeps;
};

const { router, publicProcedure } = createConsoleTRPC<ErrorsTRPCContext>();

/** The Tailscale viewer as the overview shows it; anyone else is anonymous. */
export function viewerOf(identity: ConsoleIdentity): Viewer {
  return identity.kind === "viewer"
    ? { login: identity.login, displayName: identity.displayName }
    : { login: null, displayName: null };
}

/**
 * Mutations follow the REST rule: open when no machine token is configured,
 * otherwise a Tailscale viewer or the machine token's holder.
 */
const writeProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const { identity } = ctx;
  const allowed =
    ctx.deps.machineToken === undefined ||
    identity.kind === "viewer" ||
    (identity.kind === "machine" &&
      identity.scopes.includes(ERRORS_WRITE_SCOPE));
  if (!allowed) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
  }
  return next();
});

const FAILURE_CODE = {
  not_found: "NOT_FOUND",
  conflict: "CONFLICT",
  forbidden: "FORBIDDEN",
  unavailable: "SERVICE_UNAVAILABLE",
  invalid: "BAD_REQUEST",
} as const satisfies Record<AdminFailureKind, TRPC_ERROR_CODE_KEY>;

async function translate<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AdminOperationError) {
      throw new TRPCError({
        code: FAILURE_CODE[error.kind],
        message: error.message,
        cause: error,
      });
    }
    throw error;
  }
}

function found<T>(value: T | null, message: string): T {
  if (value === null) {
    throw new TRPCError({ code: "NOT_FOUND", message });
  }
  return value;
}

/**
 * The admin API as tRPC, beside the REST routes in `admin-routes.ts`. Each
 * procedure validates its input with the shared contract and answers with
 * the same schema the REST route returns.
 */
export const errorsRouter = router({
  overview: router({
    get: publicProcedure
      .output(OverviewResponseSchema)
      .query(async ({ ctx }) =>
        ctx.deps.repo.getOverview(viewerOf(ctx.identity)),
      ),
  }),
  ops: router({
    summary: publicProcedure
      .output(OpsSummaryResponseSchema)
      .query(async ({ ctx }) => ctx.deps.repo.getOpsSummary()),
  }),
  projects: router({
    list: publicProcedure
      .output(ProjectListResponseSchema)
      .query(async ({ ctx }) => ({
        items: await ctx.deps.repo.listProjects(),
      })),
    get: publicProcedure
      .input(ProjectRefInputSchema)
      .output(ProjectSummarySchema)
      .query(async ({ ctx, input }) =>
        found(
          await ctx.deps.repo.getProject(input.idOrSlug),
          "Project not found.",
        ),
      ),
    create: writeProcedure
      .input(CreateProjectInputSchema)
      .output(ProjectSummarySchema)
      .mutation(async ({ ctx, input }) => ctx.deps.repo.createProject(input)),
    update: writeProcedure
      .input(UpdateProjectRequestSchema)
      .output(ProjectSummarySchema)
      .mutation(async ({ ctx, input: { idOrSlug, ...changes } }) =>
        found(
          await ctx.deps.repo.updateProject(idOrSlug, changes),
          "Project not found.",
        ),
      ),
  }),
  issues: router({
    list: publicProcedure
      .input(IssueListQuerySchema)
      .output(IssueListResponseSchema)
      .query(async ({ ctx, input }) => ctx.deps.repo.listIssues(input)),
    get: publicProcedure
      .input(IdInputSchema)
      .output(IssueDetailSchema)
      .query(async ({ ctx, input }) =>
        found(await ctx.deps.repo.getIssue(input.id), "Issue not found."),
      ),
    events: publicProcedure
      .input(IssueEventsInputSchema)
      .output(EventListResponseSchema)
      .query(async ({ ctx, input: { id, ...page } }) =>
        found(await ctx.deps.repo.listEvents(id, page), "Issue not found."),
      ),
    mentions: publicProcedure
      .input(IssueMentionsInputSchema)
      .output(IssueMentionsResponseSchema)
      .query(async ({ ctx, input }) => {
        const issue = found(
          await ctx.deps.repo.getIssue(input.id),
          "Issue not found.",
        );
        const ref = issue.identifier;
        if (ref === undefined || ctx.deps.fetchMentions === undefined) {
          return { ref: ref ?? issue.id, items: [], sources: [] };
        }
        return ctx.deps.fetchMentions(ref, input.limit);
      }),
    updateState: writeProcedure
      .input(UpdateIssueStateRequestSchema)
      .output(IssueDetailSchema)
      .mutation(async ({ ctx, input: { id, ...change } }) =>
        translate(async () => updateIssueState(ctx.deps, id, change)),
      ),
    bulkUpdate: writeProcedure
      .input(BulkUpdateIssuesInputSchema)
      .output(BulkUpdateIssuesResponseSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.deps.repo.bulkUpdateIssues(input),
      ),
    createTrackerIssue: writeProcedure
      .input(CreateTrackerIssueRequestSchema)
      .output(CreateTrackerIssueResponseSchema)
      .mutation(async ({ ctx, input: { id, ...triage } }) =>
        translate(async () =>
          linkTrackerIssue(
            ctx.deps,
            await requireTrackerClient(ctx.deps),
            id,
            triage,
          ),
        ),
      ),
  }),
  events: router({
    get: publicProcedure
      .input(IdInputSchema)
      .output(EventDetailSchema)
      .query(async ({ ctx, input }) =>
        found(await ctx.deps.repo.getEvent(input.id), "Event not found."),
      ),
    /** The LLM-ready Markdown stacktrace (REST's `?format=json` shape). */
    stacktrace: publicProcedure
      .input(IdInputSchema)
      .output(StacktraceResponseSchema)
      .query(async ({ ctx, input }) => {
        const detail = found(
          await ctx.deps.repo.getEvent(input.id),
          "Event not found.",
        );
        return {
          id: detail.id,
          eventId: detail.eventId,
          issueId: detail.issueId,
          stacktraceMd: detail.stacktraceMd,
        };
      }),
  }),
  releases: router({
    list: publicProcedure
      .input(ReleaseListInputSchema)
      .output(ReleaseListResponseSchema)
      .query(async ({ ctx, input }) =>
        ctx.deps.repo.listReleases(
          input.project !== undefined && input.project.length > 0
            ? input.project
            : undefined,
        ),
      ),
    create: writeProcedure
      .input(CreateReleaseInputSchema)
      .output(ReleaseItemSchema)
      .mutation(async ({ ctx, input }) =>
        found(await ctx.deps.repo.createRelease(input), "Project not found."),
      ),
  }),
  retention: router({
    run: writeProcedure
      .input(RetentionPolicyInputSchema.optional())
      .output(RetentionPolicyResponseSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.deps.repo.runRetention(
          RetentionPolicyInputSchema.parse(input ?? {}),
        ),
      ),
  }),
});

export type ErrorsRouter = typeof errorsRouter;
