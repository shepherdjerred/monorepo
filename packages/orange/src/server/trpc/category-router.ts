import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  CategoryLimitError,
  type CategoryRuleRecord,
} from "@shepherdjerred/orange/server/store-category-types.ts";
import {
  CategoryActionSchema,
  CategoryTagColorSchema,
  CategoryThresholdSchema,
  FolderSortModeSchema,
  MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
  MAX_CUSTOM_CATEGORY_PROMPT_CHARS,
  shortCategoryLabel,
  type CategoryRuleDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import { loadFolderFeed, toFolderDto } from "./folder-feed.ts";
import {
  authedProcedure,
  publicProcedure,
  trpc,
  type HnTrpcDeps,
} from "./context.ts";

const MATCH_WINDOW_MS = 48 * 60 * 60_000;

const NameSchema = z.string().trim().min(1).max(48);
const PromptSchema = z
  .string()
  .trim()
  .min(3)
  .max(MAX_CUSTOM_CATEGORY_PROMPT_CHARS);
const RuleIdsSchema = z
  .array(z.string().min(1).max(64))
  .max(PRESET_CATEGORIES.length + MAX_CUSTOM_CATEGORIES_PER_ACCOUNT);
const FolderFieldsSchema = z.object({
  name: NameSchema,
  includeRuleIds: RuleIdsSchema.min(1),
  excludeRuleIds: RuleIdsSchema,
  sortMode: FolderSortModeSchema,
  pinnedInNav: z.boolean(),
});

function presetColor(ruleId: string): CategoryRuleDto["tagColor"] {
  return (
    PRESET_CATEGORIES.find((preset) => preset.id === ruleId)?.defaultColor ??
    "GRAY"
  );
}

async function mapLimitErrors<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof CategoryLimitError) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
    }
    throw error;
  }
}

export function createCategoryRouter(deps: HnTrpcDeps) {
  const { store, categorizer } = deps;

  const customProcedure = authedProcedure.use(async ({ next }) => {
    if (!(await deps.behavior.customCategoriesEnabled())) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Custom categories are switched off",
      });
    }
    return next();
  });

  async function assertVisibleRules(
    accountId: string,
    ruleIds: readonly string[],
  ): Promise<void> {
    const rules = await store.listCategoryRules(accountId);
    const visible = new Set(rules.map((rule) => rule.id));
    if (ruleIds.some((id) => !visible.has(id))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Unknown category" });
    }
  }

  async function saveRule(accountId: string, rule: CategoryRuleRecord | null) {
    if (rule === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Unknown category" });
    }
    return {
      id: rule.id,
      backfill: await categorizer.backfillRule(accountId, rule),
    };
  }

  return trpc.router({
    list: publicProcedure.query(async ({ ctx }) => {
      const accountId = ctx.viewer?.account.id ?? null;
      const [rules, prefs, folders, spend] = await Promise.all([
        store.listCategoryRules(accountId),
        accountId === null ? [] : store.listAccountCategoryPrefs(accountId),
        accountId === null ? [] : store.listCategoryFolders(accountId),
        categorizer.spendStatus(),
      ]);
      const counts = await store.countRecentScoreMatchesByHash(
        rules.map((rule) => rule.normalizedHash),
        new Date(Date.now() - MATCH_WINDOW_MS),
      );
      const prefByRule = new Map(prefs.map((pref) => [pref.ruleId, pref]));
      const visible = new Set(rules.map((rule) => rule.id));
      return {
        rules: rules.map((rule): CategoryRuleDto => {
          const pref = prefByRule.get(rule.id);
          return {
            id: rule.id,
            slug: rule.slug,
            name: rule.name,
            shortLabel: shortCategoryLabel(rule.name),
            promptText: rule.promptText,
            isPreset: rule.isPreset,
            position: rule.position,
            action: pref?.action ?? "OFF",
            threshold: pref?.threshold ?? "BALANCED",
            tagColor: pref?.tagColor ?? presetColor(rule.id),
            recentMatchCount: counts.get(rule.normalizedHash) ?? 0,
          };
        }),
        folders: folders.map((folder) => toFolderDto(folder, visible)),
        paused: { custom: spend.customPaused, all: spend.allPaused },
      };
    }),

    setPrefs: authedProcedure
      .input(
        z.object({
          prefs: z
            .array(
              z.object({
                ruleId: z.string().min(1).max(64),
                action: CategoryActionSchema,
                threshold: CategoryThresholdSchema,
                tagColor: CategoryTagColorSchema.optional(),
              }),
            )
            .min(1)
            .max(PRESET_CATEGORIES.length + MAX_CUSTOM_CATEGORIES_PER_ACCOUNT),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const accountId = ctx.viewer.account.id;
        await assertVisibleRules(
          accountId,
          input.prefs.map((pref) => pref.ruleId),
        );
        for (const pref of input.prefs) {
          await store.upsertAccountCategoryPref(accountId, {
            ...pref,
            tagColor: pref.tagColor ?? presetColor(pref.ruleId),
          });
        }
        return { ok: true as const };
      }),

    createRule: customProcedure
      .input(z.object({ name: NameSchema, promptText: PromptSchema }))
      .mutation(({ ctx, input }) =>
        mapLimitErrors(async () => {
          const accountId = ctx.viewer.account.id;
          return saveRule(
            accountId,
            await store.createCustomCategoryRule(accountId, input),
          );
        }),
      ),

    updateRule: customProcedure
      .input(
        z.object({
          id: z.string().min(1).max(64),
          name: NameSchema,
          promptText: PromptSchema,
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const accountId = ctx.viewer.account.id;
        return saveRule(
          accountId,
          await store.updateCustomCategoryRule(accountId, input.id, {
            name: input.name,
            promptText: input.promptText,
          }),
        );
      }),

    // Deleting stays available when custom categories are switched off.
    deleteRule: authedProcedure
      .input(z.object({ id: z.string().min(1).max(64) }))
      .mutation(async ({ ctx, input }) => ({
        deleted: await store.deleteCustomCategoryRule(
          ctx.viewer.account.id,
          input.id,
        ),
      })),

    createFolder: authedProcedure
      .input(FolderFieldsSchema)
      .mutation(({ ctx, input }) =>
        mapLimitErrors(async () => {
          const accountId = ctx.viewer.account.id;
          await assertVisibleRules(accountId, [
            ...input.includeRuleIds,
            ...input.excludeRuleIds,
          ]);
          const folder = await store.createCategoryFolder(accountId, input);
          return { id: folder.id, slug: folder.slug };
        }),
      ),

    updateFolder: authedProcedure
      .input(FolderFieldsSchema.extend({ id: z.string().min(1).max(64) }))
      .mutation(async ({ ctx, input }) => {
        const accountId = ctx.viewer.account.id;
        const { id, ...fields } = input;
        await assertVisibleRules(accountId, [
          ...fields.includeRuleIds,
          ...fields.excludeRuleIds,
        ]);
        const folder = await store.updateCategoryFolder(accountId, id, fields);
        if (folder === null) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Unknown folder" });
        }
        return { id: folder.id, slug: folder.slug };
      }),

    deleteFolder: authedProcedure
      .input(z.object({ id: z.string().min(1).max(64) }))
      .mutation(async ({ ctx, input }) => ({
        deleted: await store.deleteCategoryFolder(
          ctx.viewer.account.id,
          input.id,
        ),
      })),

    folderFeed: authedProcedure
      .input(z.object({ slug: z.string().min(1).max(64) }))
      .query(({ ctx, input }) =>
        loadFolderFeed(deps, ctx.viewer.account, input.slug),
      ),
  });
}
