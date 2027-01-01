import { TRPCError } from "@trpc/server";
import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { z } from "zod";
import { VERDICT_KINDS, type PipelineRuntimeFlags } from "./engine/types.ts";
import {
  ABUSE_REPORT_CHANNELS,
  type AbuseReporter,
} from "./service/reporter.ts";
import type { AntispamProcessor } from "./service/processor.ts";
import type { AntispamRepository, VerdictRecord } from "./store/repository.ts";
import {
  serializeAbuseReport,
  serializeAccountPolicy,
  serializeAliasStats,
  serializeRule,
  serializeTrainingLabel,
  serializeVerdict,
} from "./store/serializers.ts";

export type AntispamTRPCContext = ConsoleTRPCContext & {
  readonly repository: AntispamRepository;
  readonly processor: AntispamProcessor;
  readonly reporter: AbuseReporter;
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

async function requireVerdict(
  repository: AntispamRepository,
  id: string,
): Promise<VerdictRecord> {
  const existing = await repository.getVerdict(id);
  if (existing === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Verdict not found: ${id}`,
    });
  }
  return existing;
}

function actorLabel(identity: ConsoleTRPCContext["identity"]): string {
  if (identity.kind === "viewer") return identity.login;
  if (identity.kind === "machine") return identity.id;
  return "operator";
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
      .query(async ({ ctx, input }) =>
        serializeVerdict(await requireVerdict(ctx.repository, input.id)),
      ),

    undo: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        await requireVerdict(ctx.repository, input.id);
        return serializeVerdict(await ctx.processor.undoVerdict(input.id));
      }),

    rescueAndAllow: publicProcedure
      .input(
        z.object({
          id: z.string().min(1),
          allowScope: z.enum(["sender", "domain"]),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await requireVerdict(ctx.repository, input.id);
        const result = await ctx.processor.rescueAndAllow(
          input.id,
          input.allowScope,
        );
        return {
          verdict: serializeVerdict(result.verdict),
          rule: serializeRule(result.rule),
        };
      }),

    label: publicProcedure
      .input(
        z.object({
          id: z.string().min(1),
          trueVerdict: VerdictKindSchema,
          applyAction: z
            .enum(["none", "mark_native_spam", "rescue_inbox"])
            .optional(),
          notes: z.string().max(1000).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await requireVerdict(ctx.repository, input.id);
        const result = await ctx.processor.labelVerdict({
          verdictId: input.id,
          trueVerdict: input.trueVerdict,
          applyAction: input.applyAction,
          notes: input.notes,
          labeledBy: actorLabel(ctx.identity),
        });
        return {
          label: serializeTrainingLabel(result.label),
          verdict: serializeVerdict(result.verdict),
        };
      }),

    markNativeSpam: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        await requireVerdict(ctx.repository, input.id);
        return serializeVerdict(await ctx.processor.markNativeSpam(input.id));
      }),

    previewAbuseReport: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const existing = await requireVerdict(ctx.repository, input.id);
        const preview = await ctx.reporter.preview(existing);
        return {
          ...preview,
          existingReports: preview.existingReports.map((r) =>
            serializeAbuseReport(r),
          ),
        };
      }),

    reportAbuse: publicProcedure
      .input(
        z.object({
          id: z.string().min(1),
          channels: z.array(z.enum(ABUSE_REPORT_CHANNELS)).min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const existing = await requireVerdict(ctx.repository, input.id);
        const reports = await ctx.reporter.dispatch(existing, input.channels);
        return reports.map((r) => serializeAbuseReport(r));
      }),
  }),

  corpus: router({
    stats: publicProcedure.query(({ ctx }) => ctx.repository.getCorpusStats()),
    list: publicProcedure
      .input(
        z
          .object({ limit: z.number().int().min(1).max(1000).optional() })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const items = await ctx.repository.listTrainingLabels(input?.limit);
        return items.map((item) => serializeTrainingLabel(item));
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
      .mutation(async ({ ctx, input }) =>
        serializeRule(await ctx.repository.upsertRule(input)),
      ),

    delete: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => ({
        deleted: await ctx.repository.deleteRule(input.id),
      })),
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
          useNativeSpamFolder: z.boolean().optional(),
          recruitingPolicy: SpecialCategoryPolicySchema.optional(),
          referralPolicy: SpecialCategoryPolicySchema.optional(),
          filterMarketing: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) =>
        serializeAccountPolicy(await ctx.repository.upsertAccountPolicy(input)),
      ),
  }),

  aliases: router({
    list: publicProcedure
      .input(
        z
          .object({ limit: z.number().int().min(1).max(500).optional() })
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
          .object({ limit: z.number().int().min(1).max(1000).optional() })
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
