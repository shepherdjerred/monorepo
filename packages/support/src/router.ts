import { createConsoleTRPC } from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { mapGitHubSupportEvent } from "./adapters/github.ts";
import {
  casePrincipal,
  hubScope,
  requireAdapter,
  requireDeliveryAdapter,
  requireOperator,
  requireRequesterAdapter,
} from "./access.ts";
import {
  AdapterCaseSchema,
  ApproveSchema,
  CaseRefSchema,
  ClaimSchema,
  CreateSchema,
  DeliveryCheckSchema,
  DeliveryClaimSchema,
  DeliveryUpdateSchema,
  DiscardDraftSchema,
  DraftFromCodeSchema,
  DraftSchema,
  EnvironmentSchema,
  InboundSchema,
  LinkSchema,
  ListSchema,
  NoteSchema,
  RequesterHistorySchema,
  ScoutReplyDeliveryPermissionSchema,
  SuggestLinkSchema,
  TriageSchema,
  WatchSchema,
  WriteCaseSchema,
  type Environment,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { MediaReceiptLookupSchema } from "@shepherdjerred/ops-model/support/media.ts";
import {
  ScoutConversationSchema,
  ScoutEraseSchema,
  ScoutIntakeSchema,
  ScoutIntakeStatusSchema,
  ScoutMarkReadSchema,
  ScoutRequesterSchema,
  ScoutRequesterScopeSchema,
  scoutSourceChannel,
} from "@shepherdjerred/ops-model/support/scout.ts";
import { TsmcHistoryScopeSchema } from "@shepherdjerred/ops-model/support/tsmc.ts";
import {
  perform,
  readTrackerIssueLifecycle,
  type Context,
} from "./router/context.ts";
import { scoutAttachmentRouter } from "./router/scout-attachments.ts";
import { scoutNotificationRouter } from "./router/scout-notifications.ts";
import { isTsmcSystemReporter } from "./store/tsmc-cases.ts";
import { TrackerFollowupsSchema } from "./store/tracker-followups.ts";
import { TsmcNativeIntakeSchema } from "./store/tsmc-native-intake.ts";
import { requireTsmcStaff, TsmcStaffReadSchema } from "./store/tsmc-staff.ts";
import { TsmcStaffWriteSchema } from "./store/tsmc-snapshot.ts";

const { router, publicProcedure } = createConsoleTRPC<Context>();

const caseProcedure = publicProcedure.use(({ ctx, type, next }) => {
  const actor = casePrincipal(ctx.identity, ctx.request, type === "mutation");
  return next({ ctx: { actor } });
});
const operatorProcedure = caseProcedure.use(({ ctx, next }) => {
  requireOperator(ctx.actor);
  return next();
});

async function requireRepliesEnabled(ctx: Context): Promise<void> {
  if (!(await ctx.repliesEnabled())) {
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "Support replies are paused",
    });
  }
}

async function scoutIntakeStatus(ctx: Context, environment: Environment) {
  const missing = ctx.missingScoutCredentials(environment);
  if (missing.length > 0) return { ready: false, pending: missing };
  const imported = await perform(() =>
    ctx.store.scoutHistoryImported(environment),
  );
  return {
    ready: imported,
    pending: imported ? [] : ["frozen history import"],
  };
}

function requireScoutWeb(ctx: Context, environment: Environment) {
  requireAdapter(ctx.identity, {
    product: "scout",
    environment,
    channel: "scout-web",
  });
}

const adapters = router({
  scoutAttachments: scoutAttachmentRouter,
  scoutNotifications: scoutNotificationRouter,
  ingest: publicProcedure.input(InboundSchema).mutation(({ ctx, input }) => {
    requireRequesterAdapter(ctx.identity, input);
    if (input.channel === "github-issue") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Use the GitHub event endpoint",
      });
    }
    if (
      (input.channel === "scout-web" || input.channel === "scout-discord") &&
      ScoutRequesterSchema.safeParse(input.requesterId).success
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Use the Scout intake endpoint",
      });
    }
    return perform(() => ctx.store.ingest(input));
  }),
  githubEvent: publicProcedure
    .input(
      z.object({
        environment: EnvironmentSchema,
        event: z.string().min(1).max(80),
        payload: z.unknown(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      requireAdapter(
        ctx.identity,
        {
          product: "scout",
          channel: "github-issue",
          environment: input.environment,
        },
        "ingest",
      );
      const inbound = mapGitHubSupportEvent(input);
      return inbound === null ? null : perform(() => ctx.store.ingest(inbound));
    }),
  history: publicProcedure
    .input(RequesterHistorySchema)
    .query(({ ctx, input }) => {
      requireRequesterAdapter(ctx.identity, input);
      return perform(() => ctx.store.requesterList(input));
    }),
  get: publicProcedure.input(AdapterCaseSchema).query(({ ctx, input }) => {
    requireRequesterAdapter(ctx.identity, input);
    return perform(() => ctx.store.requesterGet(input));
  }),
  mediaReceipt: publicProcedure
    .input(MediaReceiptLookupSchema)
    .query(({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "media",
        environment: input.environment,
        channel: "media",
      });
      return perform(() => ctx.store.mediaReceipt(input));
    }),
  scoutConversation: publicProcedure
    .input(ScoutConversationSchema)
    .query(({ ctx, input }) => {
      requireScoutWeb(ctx, input.environment);
      return perform(() => ctx.store.scoutConversation(input));
    }),
  scoutUnread: publicProcedure
    .input(ScoutRequesterScopeSchema)
    .query(({ ctx, input }) => {
      requireScoutWeb(ctx, input.environment);
      return perform(() => ctx.store.scoutUnread(input));
    }),
  scoutIngest: publicProcedure
    .input(ScoutIntakeSchema)
    .mutation(async ({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "scout",
        environment: input.environment,
        channel: scoutSourceChannel(input.source),
      });
      const { ready } = await scoutIntakeStatus(ctx, input.environment);
      if (!ready)
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "Scout intake has not transferred to Support",
        });
      return perform(() => ctx.store.scoutIngest(input));
    }),
  scoutIntakeStatus: publicProcedure
    .input(ScoutIntakeStatusSchema)
    .query(({ ctx, input }) => {
      requireAdapter(ctx.identity, { product: "scout", ...input });
      return scoutIntakeStatus(ctx, input.environment);
    }),
  scoutErase: publicProcedure
    .input(ScoutEraseSchema)
    .mutation(({ ctx, input }) => {
      requireScoutWeb(ctx, input.environment);
      return perform(() => ctx.store.scoutErase(input));
    }),
  scoutMarkRead: publicProcedure
    .input(ScoutMarkReadSchema)
    .mutation(({ ctx, input }) => {
      requireScoutWeb(ctx, input.environment);
      return perform(() => ctx.store.scoutMarkRead(input));
    }),
  tsmcImport: publicProcedure
    .input(
      z.strictObject({
        snapshot: z.unknown(),
        expectedDigest: z.string().regex(/^[0-9a-f]{64}$/u),
      }),
    )
    .mutation(({ ctx, input }) =>
      perform(() =>
        ctx.store.importTsmcHistory(
          ctx.identity,
          input.snapshot,
          input.expectedDigest,
        ),
      ),
    ),
  tsmcErase: publicProcedure
    .input(TsmcHistoryScopeSchema.extend({ playerId: z.uuid() }).strict())
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.eraseTsmcHistory(ctx.identity, input)),
    ),
  tsmcNativeIntake: publicProcedure
    .input(TsmcNativeIntakeSchema)
    .mutation(async ({ ctx, input }) => {
      if (isTsmcSystemReporter(input.reporter)) {
        await perform(() =>
          Promise.resolve(requireTsmcStaff(ctx.identity, input)),
        );
      } else {
        requireRequesterAdapter(ctx.identity, {
          product: "tsmc",
          channel: "minecraft",
          environment: input.environment,
          requesterId: `${input.server}:${input.reporter}`,
        });
      }
      return perform(() => ctx.store.tsmcNativeIntake(input));
    }),
  tsmcStaffRead: publicProcedure
    .input(TsmcStaffReadSchema)
    .query(({ ctx, input }) =>
      perform(() => ctx.store.tsmcStaffRead(ctx.identity, input)),
    ),
  tsmcStaffWrite: publicProcedure
    .input(TsmcStaffWriteSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.change.type === "comment" && !input.change.staffOnly) {
        await perform(() =>
          Promise.resolve(requireTsmcStaff(ctx.identity, input)),
        );
        await requireRepliesEnabled(ctx);
      }
      return perform(() => ctx.store.tsmcStaffWrite(ctx.identity, input));
    }),
  claimDelivery: publicProcedure
    .input(DeliveryClaimSchema)
    .mutation(async ({ ctx, input }) => {
      requireDeliveryAdapter(ctx.identity, input);
      await requireRepliesEnabled(ctx);
      const workerId =
        ctx.identity.kind === "machine" ? ctx.identity.id : input.workerId;
      return perform(() => ctx.store.claimDelivery({ ...input, workerId }));
    }),
  checkDelivery: publicProcedure
    .input(DeliveryCheckSchema)
    .output(z.union([z.boolean(), ScoutReplyDeliveryPermissionSchema]))
    .query(async ({ ctx, input }) => {
      requireDeliveryAdapter(ctx.identity, input);
      await requireRepliesEnabled(ctx);
      const permission = await perform(() => ctx.store.checkDelivery(input));
      return input.includeMute === true ? permission : permission === "ready";
    }),
  updateDelivery: publicProcedure
    .input(DeliveryUpdateSchema)
    .mutation(({ ctx, input }) => {
      requireDeliveryAdapter(ctx.identity, input);
      return perform(() => ctx.store.updateDelivery(input));
    }),
});

export const appRouter = router({
  whoami: caseProcedure.query(({ ctx }) => ctx.actor),
  list: caseProcedure
    .input(ListSchema)
    .query(({ ctx, input }) => perform(() => ctx.store.list(ctx.actor, input))),
  get: caseProcedure
    .input(CaseRefSchema)
    .query(({ ctx, input }) => perform(() => ctx.store.get(ctx.actor, input))),
  trackerFollowups: operatorProcedure
    .input(TrackerFollowupsSchema)
    .query(({ ctx, input }) =>
      perform(() => ctx.store.trackerFollowups(input)),
    ),
  trackerIssueLifecycle: operatorProcedure
    .input(CaseRefSchema)
    .query(({ ctx, input }) => readTrackerIssueLifecycle(ctx, input.id)),
  counts: caseProcedure.query(({ ctx }) =>
    perform(() => ctx.store.counts(ctx.actor)),
  ),
  hubCounts: publicProcedure.query(({ ctx }) => {
    const identity = ctx.identity;
    if (identity.kind !== "machine" || !identity.scopes.includes(hubScope)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Hub count credential required",
      });
    }
    return perform(() =>
      ctx.store.counts({ id: identity.id, role: "operator" }),
    );
  }),
  create: operatorProcedure
    .input(CreateSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.create(ctx.actor, input)),
    ),
  claim: caseProcedure
    .input(ClaimSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.claim(ctx.actor, input)),
    ),
  triage: caseProcedure
    .input(TriageSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.triage(ctx.actor, input)),
    ),
  note: caseProcedure
    .input(NoteSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.note(ctx.actor, input)),
    ),
  draft: caseProcedure
    .input(DraftSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.draft(ctx.actor, input)),
    ),
  codeDraftsAvailable: operatorProcedure.query(
    async ({ ctx }) =>
      ctx.codeDrafts !== undefined && (await ctx.codeDraftsEnabled()),
  ),
  draftFromCode: operatorProcedure
    .input(DraftFromCodeSchema)
    .mutation(async ({ ctx, input }) => {
      if (ctx.codeDrafts === undefined || !(await ctx.codeDraftsEnabled())) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Code drafting is unavailable",
        });
      }
      const generate = ctx.codeDrafts;
      return perform(() => ctx.store.draftFromCode(ctx.actor, input, generate));
    }),
  discardDraft: operatorProcedure
    .input(DiscardDraftSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.discardDraft(ctx.actor, input)),
    ),
  suggestLink: caseProcedure
    .input(SuggestLinkSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.suggestLink(ctx.actor, input)),
    ),
  link: operatorProcedure
    .input(LinkSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.link(ctx.actor, input)),
    ),
  approve: operatorProcedure
    .input(ApproveSchema)
    .mutation(async ({ ctx, input }) => {
      await requireRepliesEnabled(ctx);
      return perform(() => ctx.store.approve(ctx.actor, input));
    }),
  deleteCase: operatorProcedure
    .input(WriteCaseSchema)
    .mutation(({ ctx, input }) =>
      perform(() => ctx.store.deleteCase(ctx.actor, input)),
    ),
  watch: caseProcedure
    .input(WatchSchema)
    .query(({ ctx, input }) =>
      perform(() => ctx.store.watch(ctx.actor, input)),
    ),
  adapters,
});

export type AppRouter = typeof appRouter;
