import { buildDareShortlist } from "#src/dares/dare-shortlist.ts";
import {
  createDareDraft,
  deleteDareDraft,
  prepareDareDraft,
  reviseDareDraft,
  type PreparedDareDraft,
} from "#src/dares/lifecycle/dare-draft.ts";
import { createDareConfirmationIntent } from "#src/dares/lifecycle/dare-intent.ts";
import {
  inspectVisibleDare,
  listVisibleDares,
} from "#src/dares/presentation/dare-view.ts";
import type { DareInspection } from "#src/dares/presentation/dare-view-model.ts";
import { renderDareSqlSemanticProofPlan } from "#src/dares/sql/dare-sql-description.ts";
import { compileDareSql } from "#src/dares/sql/dare-sql.ts";
import { defaultDareDependencies } from "#src/dares/dare-common.ts";
import { dareLanguagePayload } from "#src/explore/tools/dare-language.ts";
import {
  dareDraftChannel,
  type DareExploreToolsInput,
} from "#src/explore/tools/dare-tool-context.ts";
import { definitionFromTool } from "#src/explore/tools/dare-tool-definition-resolution.ts";
import {
  dareCardResult,
  dareDomainResult,
  dareToolResult,
} from "#src/explore/tools/dare-tool-result.ts";
import {
  DareActionToolInputSchema,
  DareDefinitionToolInputSchema,
  DareDeleteToolInputSchema,
  DareInspectToolInputSchema,
  DareListToolInputSchema,
  DarePreviewToolInputSchema,
  DareScoutQlToolInputSchema,
  ReviseDareToolInputSchema,
} from "#src/explore/tools/dare-tool-schemas.ts";
import type { DareDraftResult } from "@scout-for-lol/data/model/dares/dare-tool-card.ts";

const result = dareToolResult;
const safeDomainResult = dareDomainResult;

/** The card for a saved draft, whether it is new or a revision. */
function savedDraft(saved: {
  dareId: number;
  revision: number;
  draft: PreparedDareDraft;
}): DareDraftResult {
  const { draft } = saved;
  return {
    dareId: saved.dareId,
    revision: saved.revision,
    canonicalScoutQl: draft.compilation.canonicalSql,
    queryHash: draft.compilation.queryHash,
    originalText: draft.originalText,
    plainLanguage: draft.plainLanguage,
    semanticProofPlan: renderDareSqlSemanticProofPlan(draft.compilation),
    preview: draft.preview,
    sqlIsBinding: true,
    targetAliases: draft.targets.map((target) => target.alias),
  };
}

/** What a person is agreeing to when they confirm an action on a Dare. */
function dareTerms(dare: DareInspection) {
  return {
    originalText: dare.originalText,
    plainLanguage: dare.plainLanguage,
    canonicalScoutQl: dare.canonicalScoutQl,
    semanticProofPlan: dare.semanticProofPlan,
    sqlIsBinding: true as const,
    targetAliases: dare.targets.map((target) => target.alias),
  };
}

function createDareReadExecutors(input: DareExploreToolsInput) {
  const { prismaClient } = input.dependencies ?? defaultDareDependencies;
  return {
    list: (raw: unknown) =>
      input.track("list_dares", async () => {
        const parsed = DareListToolInputSchema.parse(raw);
        const dares = await listVisibleDares(
          {
            serverId: input.capability.serverId,
            viewerDiscordId: input.requesterId,
            scope: parsed.scope,
            ...(parsed.search === undefined ? {} : { search: parsed.search }),
          },
          prismaClient,
        );
        return result(
          "listed",
          `Found ${dares.length.toString()} visible dares.`,
          { dares },
        );
      }),
    inspect: (raw: unknown) =>
      input.track("inspect_dare", async () => {
        const parsed = DareInspectToolInputSchema.parse(raw);
        const dare = await inspectVisibleDare(
          {
            dareId: parsed.dareId,
            serverId: input.capability.serverId,
            viewerDiscordId: input.requesterId,
          },
          prismaClient,
        );
        return dare === null
          ? result("not_found", "That dare is not visible to this user.", null)
          : result("inspected", "Loaded the frozen dare contract.", { dare });
      }),
  };
}
export function createDareToolExecutors(input: DareExploreToolsInput) {
  const dependencies = input.dependencies ?? defaultDareDependencies;
  let shortlistPromise: ReturnType<typeof buildDareShortlist> | undefined;
  const shortlist = () => {
    shortlistPromise ??= buildDareShortlist(
      input.capability.serverId,
      input.requesterId,
      dependencies.prismaClient,
    );
    return shortlistPromise;
  };
  const definition = async (raw: unknown) =>
    definitionFromTool(
      DareDefinitionToolInputSchema.parse(raw),
      await shortlist(),
    );
  const resolvedTargets = async (requestedKeys: readonly string[]) => {
    const available = await shortlist();
    return [...new Set(requestedKeys)].map((key) => {
      const target = available.find((candidate) => candidate.key === key);
      if (target === undefined) {
        throw new Error(`Dare target ${key} is not in the current shortlist.`);
      }
      return target;
    });
  };

  return {
    language: () =>
      input.track("get_dare_language", async () => {
        const targets = await shortlist();
        return result(
          "language",
          targets.length === 0
            ? "No eligible targets are currently linked in this guild."
            : "Use only these target keys and the closed contract schema.",
          dareLanguagePayload({ targets }),
        );
      }),
    validateScoutQl: (raw: unknown) =>
      input.track("validate_dare_scoutql", async () => {
        const parsed = DareScoutQlToolInputSchema.parse(raw);
        const targets = await resolvedTargets(parsed.targetKeys);
        try {
          const compilation = await compileDareSql({
            queryText: parsed.queryText,
            targetKeys: targets.map((target) => target.key),
          });
          return result(
            "valid_sql",
            "The standard SQL Dare contract is valid and canonically formatted.",
            {
              canonicalSql: compilation.canonicalSql,
              queryHash: compilation.queryHash,
              facts: compilation.facts,
              finality: compilation.finality,
            },
          );
        } catch (error) {
          return result("invalid_sql", "The Dare SQL is not valid.", {
            issues: [error instanceof Error ? error.message : String(error)],
          });
        }
      }),
    validate: (raw: unknown) =>
      input.track("validate_dare_contract", async () => {
        const prepared = await prepareDareDraft(await definition(raw));
        return prepared.kind === "valid"
          ? result("valid", "The standard SQL dare contract is valid.", {
              canonicalSql: prepared.draft.compilation.canonicalSql,
              queryHash: prepared.draft.compilation.queryHash,
              facts: prepared.draft.compilation.facts,
              finality: prepared.draft.compilation.finality,
              plainLanguage: prepared.draft.plainLanguage,
              semanticProofPlan: renderDareSqlSemanticProofPlan(
                prepared.draft.compilation,
              ),
              preview: prepared.draft.preview,
            })
          : result("invalid", "The dare contract needs revision.", {
              issues: prepared.issues,
            });
      }),
    preview: (raw: unknown) =>
      input.track("preview_dare_contract", async () => {
        const parsed = DarePreviewToolInputSchema.parse(raw);
        const prepared = await prepareDareDraft({
          ...definitionFromTool(parsed, await shortlist()),
          historyDays: parsed.historyDays,
        });
        if (prepared.kind === "invalid") {
          return result("invalid", "The dare contract needs revision.", {
            issues: prepared.issues,
          });
        }
        return result("previewed", "Historically executed the canonical SQL.", {
          ...prepared.draft.preview,
          start: new Date(
            Date.now() - parsed.historyDays * 24 * 60 * 60 * 1000,
          ).toISOString(),
          end: new Date().toISOString(),
          canonicalSql: prepared.draft.compilation.canonicalSql,
          plainLanguage: prepared.draft.plainLanguage,
        });
      }),
    create: (raw: unknown) =>
      input.track("create_dare_draft", async () => {
        const created = await createDareDraft(
          {
            ...(await definition(raw)),
            serverId: input.capability.serverId,
            channelId: dareDraftChannel(input),
            challengerDiscordId: input.requesterId,
            originConversationId: input.conversationId,
          },
          dependencies,
        );
        if (created.kind !== "created") {
          return safeDomainResult(created, "The dare draft was not created.");
        }
        return dareCardResult({
          kind: "created",
          message: "The private SQL dare draft was saved.",
          data: savedDraft(created),
        });
      }),
    revise: (raw: unknown) =>
      input.track("revise_dare_draft", async () => {
        const parsed = ReviseDareToolInputSchema.parse(raw);
        const revised = await reviseDareDraft(
          {
            dareId: parsed.dareId,
            serverId: input.capability.serverId,
            challengerDiscordId: input.requesterId,
            expectedRevision: parsed.expectedRevision,
            definition: definitionFromTool(parsed, await shortlist()),
          },
          dependencies,
        );
        if (revised.kind !== "revised") {
          return safeDomainResult(revised, "The dare draft was not revised.");
        }
        return dareCardResult({
          kind: "revised",
          message: "A new private SQL revision was saved.",
          data: savedDraft(revised),
        });
      }),
    ...createDareReadExecutors(input),
    prepareAction: (raw: unknown) =>
      input.track("prepare_dare_action", async () => {
        const parsed = DareActionToolInputSchema.parse(raw);
        const intent = await createDareConfirmationIntent(
          {
            dareId: parsed.dareId,
            serverId: input.capability.serverId,
            actorDiscordId: input.requesterId,
            expectedRevision: parsed.expectedRevision,
            payload: parsed.payload,
            idempotencyKey: globalThis.crypto.randomUUID(),
          },
          dependencies,
        );
        const dare =
          intent.kind === "intent_created"
            ? await inspectVisibleDare(
                {
                  dareId: parsed.dareId,
                  serverId: input.capability.serverId,
                  viewerDiscordId: input.requesterId,
                },
                dependencies.prismaClient,
              )
            : null;
        return intent.kind === "intent_created"
          ? dareCardResult({
              kind: "confirmation_required",
              message:
                "The action is ready for explicit confirmation and expires in ten minutes.",
              data: {
                intentId: intent.intentId,
                action: intent.action,
                expiresAt: intent.expiresAt.toISOString(),
                dareId: parsed.dareId,
                revision: parsed.expectedRevision,
                ...(dare === null ? {} : dareTerms(dare)),
              },
            })
          : safeDomainResult(intent, "The action could not be prepared.");
      }),
    deleteDraft: (raw: unknown) =>
      input.track("delete_dare_draft", async () => {
        const parsed = DareDeleteToolInputSchema.parse(raw);
        const deleted = await deleteDareDraft(
          {
            dareId: parsed.dareId,
            serverId: input.capability.serverId,
            challengerDiscordId: input.requesterId,
            expectedRevision: parsed.expectedRevision,
          },
          dependencies,
        );
        return safeDomainResult(
          deleted,
          deleted.kind === "deleted"
            ? "The private draft was deleted."
            : "That draft cannot be deleted.",
        );
      }),
  };
}
