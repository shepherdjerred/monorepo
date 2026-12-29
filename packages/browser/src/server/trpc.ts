import { initTRPC, TRPCError } from "@trpc/server";
import { z } from "zod";
import { HostHeartbeatSchema } from "#contract/fleet-schemas.ts";
import {
  CreateReportInputSchema,
  ListReportsInputSchema,
  ReportIdSchema,
} from "#contract/report-schemas.ts";
import {
  ActionInputSchema,
  AddInitScriptInputSchema,
  CreateSessionInputSchema,
  ElementQueryInputSchema,
  EmulationInputSchema,
  EvaluateInputSchema,
  FrameInputSchema,
  NavigateInputSchema,
  NetworkFilterSchema,
  OpenTabInputSchema,
  ProfileNameSchema,
  type ScopeName,
  ScreenshotInputSchema,
  SnapshotInputSchema,
  StartProfileInputSchema,
  WaitInputSchema,
} from "#contract/schemas.ts";
import { FillSecretInputSchema } from "#contract/secret-fill-schemas.ts";
import type { BrowserManager } from "#core/manager.ts";
import {
  BrowserIdpiBlockedError,
  BrowserNotFoundError,
  BrowserOperationError,
} from "#core/types.ts";
import { BrowserPolicyError } from "#security/policy.ts";

export type BrowserTrpcContext = {
  readonly manager: BrowserManager;
  readonly scope: ScopeName;
};

const t = initTRPC.context<BrowserTrpcContext>().create();

const OPERATION_ERROR_CODES = {
  400: "BAD_REQUEST",
  404: "NOT_FOUND",
  409: "CONFLICT",
  422: "UNPROCESSABLE_CONTENT",
  500: "INTERNAL_SERVER_ERROR",
} as const;

function toDomainTrpcError(error: unknown): TRPCError | null {
  if (error instanceof TRPCError) return error;
  if (error instanceof BrowserPolicyError) {
    return new TRPCError({
      code: error.code === "FORBIDDEN" ? "FORBIDDEN" : "BAD_REQUEST",
      message: error.message,
    });
  }
  if (error instanceof BrowserIdpiBlockedError) {
    return new TRPCError({ code: "FORBIDDEN", message: error.message });
  }
  if (error instanceof BrowserOperationError) {
    return new TRPCError({
      code: OPERATION_ERROR_CODES[error.status],
      message: error.message,
      cause: error,
    });
  }
  if (error instanceof BrowserNotFoundError) {
    return new TRPCError({ code: "NOT_FOUND", message: error.message });
  }
  return null;
}

const withDomainErrors = t.middleware(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.code === "INTERNAL_SERVER_ERROR") {
    const mapped = toDomainTrpcError(result.error.cause);
    if (mapped !== null) {
      throw mapped;
    }
  }
  return result;
});

const proc = t.procedure.use(withDomainErrors);

export const browserRouter = t.router({
  health: proc.query(({ ctx }) => ({
    ok: true,
    host: ctx.manager.host,
    scope: ctx.scope,
  })),

  status: proc.query(({ ctx }) => ctx.manager.status(ctx.scope)),

  doctor: proc.mutation(({ ctx }) => ctx.manager.doctor()),

  reap: proc.mutation(({ ctx }) => ctx.manager.reapExpired()),

  sessions: t.router({
    create: proc
      .input(CreateSessionInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.manager.createSession(ctx.scope, input),
      ),
    list: proc.query(({ ctx }) => ctx.manager.listSessions(ctx.scope)),
    revoke: proc
      .input(z.object({ sessionId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        ctx.manager.revokeSession(ctx.scope, input.sessionId),
      ),
  }),

  profiles: t.router({
    list: proc.query(({ ctx }) => ctx.manager.listProfiles(ctx.scope)),
    create: proc
      .input(z.object({ name: ProfileNameSchema }))
      .mutation(({ ctx, input }) =>
        ctx.manager.profiles.create(ctx.scope, input.name),
      ),
    start: proc
      .input(StartProfileInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.startProfile(ctx.scope, input)),
    stop: proc
      .input(z.object({ name: ProfileNameSchema }))
      .mutation(({ ctx, input }) =>
        ctx.manager.stopProfile(ctx.scope, input.name),
      ),
  }),

  tabs: t.router({
    open: proc
      .input(OpenTabInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.openTab(ctx.scope, input)),
    list: proc
      .input(
        z
          .object({
            sessionId: z.string().min(1).optional(),
            profileName: ProfileNameSchema.optional(),
          })
          .optional(),
      )
      .query(({ ctx, input }) => ctx.manager.listTabs(ctx.scope, input)),
    close: proc
      .input(z.object({ tabId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        ctx.manager.closeTab(ctx.scope, input.tabId),
      ),
    navigate: proc
      .input(NavigateInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.navigate(ctx.scope, input)),
    wait: proc
      .input(WaitInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.wait(ctx.scope, input)),
    url: proc
      .input(z.object({ tabId: z.string().min(1) }))
      .query(({ ctx, input }) => ctx.manager.getUrl(ctx.scope, input.tabId)),
    html: proc
      .input(z.object({ tabId: z.string().min(1) }))
      .query(({ ctx, input }) => ctx.manager.getHtml(ctx.scope, input.tabId)),
    text: proc
      .input(
        z.object({
          tabId: z.string().min(1),
          maxChars: z.number().int().min(500).max(200_000).optional(),
        }),
      )
      .query(({ ctx, input }) =>
        ctx.manager.getText(ctx.scope, input.tabId, input.maxChars),
      ),
    snapshot: proc
      .input(SnapshotInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.snapshot(ctx.scope, input)),
    action: proc
      .input(ActionInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.action(ctx.scope, input)),
    screenshot: proc
      .input(ScreenshotInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.screenshot(ctx.scope, input)),
    operatorPreviewScreenshot: proc
      .input(ScreenshotInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.manager.operatorPreviewScreenshot(ctx.scope, input),
      ),
    evaluate: proc
      .input(EvaluateInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.evaluate(ctx.scope, input)),
    addInitScript: proc
      .input(AddInitScriptInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.manager.addInitScript(ctx.scope, input),
      ),
    network: proc
      .input(NetworkFilterSchema)
      .query(({ ctx, input }) => ctx.manager.networkCapture(ctx.scope, input)),
    console: proc
      .input(
        z.object({
          tabId: z.string().min(1),
          clear: z.boolean().default(false),
        }),
      )
      .query(({ ctx, input }) =>
        ctx.manager.consoleLogs(ctx.scope, input.tabId, input.clear),
      ),
    errors: proc
      .input(
        z.object({
          tabId: z.string().min(1),
          clear: z.boolean().default(false),
        }),
      )
      .query(({ ctx, input }) =>
        ctx.manager.pageErrors(ctx.scope, input.tabId, input.clear),
      ),
    frame: proc
      .input(FrameInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.switchFrame(ctx.scope, input)),
    emulation: proc
      .input(EmulationInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.setEmulation(ctx.scope, input)),
    queryElement: proc
      .input(ElementQueryInputSchema)
      .query(({ ctx, input }) => ctx.manager.queryElement(ctx.scope, input)),
    cleanStatus: proc
      .input(z.object({ tabId: z.string().min(1) }))
      .query(({ ctx, input }) =>
        ctx.manager.tabCleanStatus(ctx.scope, input.tabId),
      ),
    fillSecret: proc
      .input(FillSecretInputSchema)
      .mutation(({ ctx, input }) => ctx.manager.fillSecret(ctx.scope, input)),
    saveVideo: proc
      .input(z.object({ tabId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        ctx.manager.saveVideoPath(ctx.scope, input.tabId),
      ),
  }),

  reports: t.router({
    create: proc
      .input(CreateReportInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.manager.reports.create(ctx.scope, input),
      ),
    list: proc
      .input(ListReportsInputSchema)
      .query(({ ctx, input }) => ctx.manager.reports.list(ctx.scope, input)),
    get: proc
      .input(z.object({ id: ReportIdSchema }))
      .query(({ ctx, input }) => ctx.manager.reports.get(ctx.scope, input.id)),
  }),

  fleet: t.router({
    overview: proc.query(({ ctx }) => ctx.manager.fleetOverview(ctx.scope)),
    heartbeat: proc
      .input(HostHeartbeatSchema)
      .mutation(({ ctx, input }) =>
        ctx.manager.recordHeartbeat(ctx.scope, input),
      ),
  }),
});

export type AppRouter = typeof browserRouter;
