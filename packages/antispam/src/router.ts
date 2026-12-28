import { TRPCError } from "@trpc/server";
import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { z } from "zod";
import { VERDICT_KINDS, type PipelineRuntimeFlags } from "./engine/types.ts";
import type { AntispamProcessor } from "./service/processor.ts";
import type {
  AccountPolicyRecord,
  AliasStatsRecord,
  AntispamRepository,
  RuleRecord,
  VerdictRecord,
} from "./store/repository.ts";

export type AntispamTRPCContext = ConsoleTRPCContext & {
  readonly repository: AntispamRepository;
  readonly processor: AntispamProcessor;
  readonly getFlags: () => Promise<PipelineRuntimeFlags>;
};

const { router, publicProcedure } = createConsoleTRPC<AntispamTRPCContext>();

const VerdictKindSchema = z.enum(VERDICT_KINDS);
const ActionStatusSchema = z.enum([
  "kept",
  "shadow_would_move",
  "moved",
  "undone",
  "rescued",
]);
const AccountModeSchema = z.enum(["disabled", "shadow", "active"]);
const SpecialCategoryPolicySchema = z.enum([
  "keep_inbox",
  "separate_folder",
  "suspected_spam",
]);
const RuleKindSchema = z.enum([
  "allowlist",
  "blocklist",
  "alias_quarantine",
  "llm_prompt",
]);
const RuleActionSchema = z.enum(["keep", "move_spam", "escalate"]);

function serializeVerdict(record: VerdictRecord) {
  return {
    id: record.id,
    accountId: record.accountId,
    mailboxMessageId: record.mailboxMessageId,
    mailboxEventSeq: record.mailboxEventSeq.toString(),
    stage: record.stage,
    tierUsed: record.tierUsed,
    verdict: record.verdict,
    confidence: record.confidence,
    category: record.category,
    reason: record.reason,
    modelId: record.modelId,
    actionStatus: record.actionStatus,
    targetFolder: record.targetFolder,
    mailboxActionId: record.mailboxActionId,
    aliasClass: record.aliasClass,
    deliveredTo: record.deliveredTo,
    fromAddress: record.fromAddress,
    subject: record.subject,
    excerptText: record.excerptText,
    pitchIndicators: [...record.pitchIndicators],
    obfuscationFlags: [...record.obfuscationFlags],
    authSummary: record.authSummary,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function serializeRule(record: RuleRecord) {
  return {
    id: record.id,
    kind: record.kind,
    scopeAccountId: record.scopeAccountId ?? null,
    matchField: record.matchField ?? null,
    matchValue: record.matchValue ?? null,
    promptText: record.promptText ?? null,
    action: record.action,
    enabled: record.enabled,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function serializeAccountPolicy(record: AccountPolicyRecord) {
  return {
    accountId: record.accountId,
    emailAddress: record.emailAddress,
    provider: record.provider,
    mode: record.mode,
    targetFolder: record.targetFolder,
    recruitingPolicy: record.recruitingPolicy,
    referralPolicy: record.referralPolicy,
    filterMarketing: record.filterMarketing,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function serializeAliasStats(record: AliasStatsRecord) {
  return {
    id: record.id,
    accountId: record.accountId,
    deliveredTo: record.deliveredTo,
    totalCount: record.totalCount,
    spamCount: record.spamCount,
    rescuedCount: record.rescuedCount,
    lastSeenAt: record.lastSeenAt.toISOString(),
  };
}

/** Shared tRPC contract consumed by the browser, toolkit, Temporal, and CI. */
export const appRouter = router({
  status: publicProcedure
    .input(z.object({ subject: z.string().min(1).optional() }))
    .query(({ input }) => ({
      service: "antispam",
      title: "Antispam",
      message: `Ready for ${input.subject ?? "operators"}`,
    })),

  overview: publicProcedure.query(async ({ ctx }) => {
    const [stats, flags] = await Promise.all([
      ctx.repository.getOverviewStats(),
      ctx.getFlags(),
    ]);
    return {
      totalVerdicts: stats.totalVerdicts,
      spamCaught: stats.spamCaught,
      shadowWouldMove: stats.shadowWouldMove,
      movedCount: stats.movedCount,
      rescuedCount: stats.rescuedCount,
      falsePositiveRate: stats.falsePositiveRate,
      cursorEventSeq: stats.cursorEventSeq.toString(),
      flags,
    };
  }),

  verdicts: router({
    list: publicProcedure
      .input(
        z
          .object({
            accountId: z.string().min(1).optional(),
            verdict: VerdictKindSchema.optional(),
            actionStatus: ActionStatusSchema.optional(),
            limit: z.number().int().min(1).max(500).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const items = await ctx.repository.listVerdicts(input);
        return items.map((item) => serializeVerdict(item));
      }),

    get: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const record = await ctx.repository.getVerdict(input.id);
        if (record === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Verdict not found: ${input.id}`,
          });
        }
        return serializeVerdict(record);
      }),

    undo: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const existing = await ctx.repository.getVerdict(input.id);
        if (existing === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Verdict not found: ${input.id}`,
          });
        }
        const updated = await ctx.processor.undoVerdict(input.id);
        return serializeVerdict(updated);
      }),

    rescueAndAllow: publicProcedure
      .input(
        z.object({
          id: z.string().min(1),
          allowScope: z.enum(["sender", "domain"]),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const existing = await ctx.repository.getVerdict(input.id);
        if (existing === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Verdict not found: ${input.id}`,
          });
        }
        const result = await ctx.processor.rescueAndAllow(
          input.id,
          input.allowScope,
        );
        return {
          verdict: serializeVerdict(result.verdict),
          rule: serializeRule(result.rule),
        };
      }),
  }),

  rules: router({
    list: publicProcedure.query(async ({ ctx }) => {
      const items = await ctx.repository.listRules();
      return items.map((item) => serializeRule(item));
    }),

    upsert: publicProcedure
      .input(
        z.object({
          id: z.string().min(1).optional(),
          kind: RuleKindSchema,
          scopeAccountId: z.string().min(1).nullable().optional(),
          matchField: z.string().min(1).nullable().optional(),
          matchValue: z.string().min(1).nullable().optional(),
          promptText: z.string().min(1).nullable().optional(),
          action: RuleActionSchema,
          enabled: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const saved = await ctx.repository.upsertRule(input);
        return serializeRule(saved);
      }),

    delete: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const deleted = await ctx.repository.deleteRule(input.id);
        return { deleted };
      }),
  }),

  accounts: router({
    list: publicProcedure.query(async ({ ctx }) => {
      const items = await ctx.repository.listAccountPolicies();
      return items.map((item) => serializeAccountPolicy(item));
    }),

    updatePolicy: publicProcedure
      .input(
        z.object({
          accountId: z.string().min(1),
          emailAddress: z.string().min(1).optional(),
          provider: z.string().min(1).optional(),
          mode: AccountModeSchema.optional(),
          targetFolder: z.string().min(1).optional(),
          recruitingPolicy: SpecialCategoryPolicySchema.optional(),
          referralPolicy: SpecialCategoryPolicySchema.optional(),
          filterMarketing: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const updated = await ctx.repository.upsertAccountPolicy(input);
        return serializeAccountPolicy(updated);
      }),
  }),

  aliases: router({
    list: publicProcedure
      .input(
        z
          .object({
            limit: z.number().int().min(1).max(500).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const items = await ctx.repository.listAliasStats(input?.limit);
        return items.map((item) => serializeAliasStats(item));
      }),
  }),

  reconcile: router({
    trigger: publicProcedure
      .input(
        z
          .object({
            limit: z.number().int().min(1).max(1000).optional(),
          })
          .optional(),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.processor.reconcile(input?.limit);
        return {
          processed: result.processed,
          lastEventSeq: result.lastEventSeq.toString(),
          verdictsCreated: result.verdictsCreated,
          feedbackRecorded: result.feedbackRecorded,
        };
      }),
  }),
});

export type AppRouter = typeof appRouter;
