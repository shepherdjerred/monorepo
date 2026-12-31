import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { mapGitHubSupportEvent } from "./adapters/github.ts";
import {
  casePrincipal,
  hubScope,
  requireAdapter,
  requireOperator,
  requireRequesterAdapter,
} from "./access.ts";
import {
  AdapterCaseSchema,
  ApproveSchema,
  CaseRefSchema,
  ClaimSchema,
  CreateSchema,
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
  SuggestLinkSchema,
  TriageSchema,
  WatchSchema,
  WriteCaseSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  ScoutConversationSchema,
  ScoutIntakeSchema,
  ScoutIntakeStatusSchema,
  ScoutMarkReadSchema,
  ScoutRequesterSchema,
  scoutSourceChannel,
} from "@shepherdjerred/ops-model/support/scout.ts";
import type { SupportStore } from "./store/index.ts";
import { SupportStoreError } from "./store/primitives.ts";
import type { CodeDraftGenerator } from "./code-drafts/generate.ts";
import { TsmcHistoryScopeSchema } from "@shepherdjerred/ops-model/support/tsmc.ts";

type Context = ConsoleTRPCContext & {
  readonly request: Request;
  readonly store: SupportStore;
  readonly repliesEnabled: () => Promise<boolean>;
  readonly codeDrafts?: CodeDraftGenerator | undefined;
  readonly codeDraftsEnabled: () => Promise<boolean>;
};

const { router, publicProcedure } = createConsoleTRPC<Context>();

async function perform<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SupportStoreError) {
      throw new TRPCError({ code: error.code, message: error.message });
    }
    // Driver errors can contain SQL, connection details or support content.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Support storage operation failed",
    });
  }
}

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

const adapters = router({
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
  scoutConversation: publicProcedure
    .input(ScoutConversationSchema)
    .query(({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "scout",
        environment: input.environment,
        channel: "scout-web",
      });
      return perform(() => ctx.store.scoutConversation(input));
    }),
  scoutIngest: publicProcedure
    .input(ScoutIntakeSchema)
    .mutation(({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "scout",
        environment: input.environment,
        channel: scoutSourceChannel(input.source),
      });
      return perform(() => ctx.store.scoutIngest(input));
    }),
  scoutIntakeStatus: publicProcedure
    .input(ScoutIntakeStatusSchema)
    .query(({ ctx, input }) => {
      requireAdapter(ctx.identity, { product: "scout", ...input });
      return {
        ready: false,
        pending: ["screenshots", "erasure", "notifications"],
      };
    }),
  scoutMarkRead: publicProcedure
    .input(ScoutMarkReadSchema)
    .mutation(({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "scout",
        environment: input.environment,
        channel: "scout-web",
      });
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
  claimDelivery: publicProcedure
    .input(DeliveryClaimSchema)
    .mutation(async ({ ctx, input }) => {
      requireAdapter(
        ctx.identity,
        input,
        input.channel === "github-issue" ? "delivery" : undefined,
      );
      await requireRepliesEnabled(ctx);
      const workerId =
        ctx.identity.kind === "machine" ? ctx.identity.id : input.workerId;
      return perform(() => ctx.store.claimDelivery({ ...input, workerId }));
    }),
  updateDelivery: publicProcedure
    .input(DeliveryUpdateSchema)
    .mutation(({ ctx, input }) => {
      requireAdapter(
        ctx.identity,
        input,
        input.channel === "github-issue" ? "delivery" : undefined,
      );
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
