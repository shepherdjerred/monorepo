import { exploreAnalysisEnabled } from "#src/config/dynamic.ts";
import { prisma } from "#src/database/index.ts";
import { loadoutPairsInPreview } from "#src/explore-match/loadout-view.ts";
import {
  isExploreMatchSnapshotSupported,
  matchIdsInPreview,
} from "#src/explore-match/match-view.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import {
  createMatchReviewTools,
  type ReviewedMatch,
} from "#src/explore/analysis/review-tool.ts";
import { createAnalysisTools } from "#src/explore/analysis/tools.ts";
import type { CreationCapability } from "#src/explore/creation/capability.ts";
import { emptyResultReason } from "#src/explore/empty-result-reason.ts";
import { createGatedExploreTools } from "#src/explore/gated-tools.ts";
import { registerExploreToolContracts } from "#src/explore/inspection/tool-contracts.ts";
import {
  enabledExploreSkills,
  type ExploreSkillOptions,
} from "#src/explore/skills/registry.ts";
import { createLoadSkillTool } from "#src/explore/skills/tool.ts";
import { createClashExploreTools } from "#src/explore/tools/clash-tools.ts";
import { createGameStateTools } from "#src/explore/tools/game-state-tools.ts";
import type { DareExploreCapability } from "#src/explore/tools/dare-capability.ts";
import type { HallExploreCapability } from "#src/explore/tools/hall-tools.ts";
import { createLeagueExploreTools } from "#src/explore/tools/league-tools.ts";
import {
  createListMyServersTool,
  QueryServersSchema,
  resolveTurnScope,
} from "#src/explore/tools/server-scope.ts";
import { createTrackedToolRunner } from "#src/lib/llm-runtime.ts";
import { scoutExploreToolCallsTotal } from "#src/metrics/explore.ts";
import {
  reportQueryModelPreviewSummary,
  reportQueryPreviewSummary,
} from "#src/reports/ai/report-query-preview-summary.ts";
import {
  createFormatTool,
  createValidateTool,
  QueryResultToolOutputSchema,
  validateQuery,
  type ToolTracker,
} from "#src/reports/ai/scoutql-tools.ts";
import { fetchMatchSupport } from "#src/reports/duckdb/community/match-support.ts";
import { ScopeRefusedError } from "#src/reports/duckdb/plan-source.ts";
import { ScanBudgetExceededError } from "#src/reports/duckdb/plan-budget.ts";
import { resolvePlayerIdentities } from "#src/reports/identity.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import {
  EXPLORE_MAX_PREVIEW_CALLS,
  EXPLORE_MAX_TOOL_CALLS,
  EXPLORE_MODEL_PREVIEW_MAX_ROWS,
  ReportQueryTextSchema,
  type ReportAiPreviewSummary,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";
import { quoteScoutQlString } from "@scout-for-lol/data/model/scoutql/editor/format-expr.ts";
import type {
  ScoutQlPlan,
  ScoutQlSource,
} from "@scout-for-lol/data/model/scoutql/parse/plan.ts";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { tool } from "ai";
import { z } from "zod";

const ExploreLoadoutPairKeySchema = z.tuple([z.string(), z.string()]);

function describeExploreLoadoutPairs(pairs: Set<string>): string {
  return [...pairs]
    .map((pair) => ExploreLoadoutPairKeySchema.parse(JSON.parse(pair)))
    .map(([matchId, puuid]) => `(${matchId}, ${puuid})`)
    .join(", ");
}

export type RunState = {
  authorizedProfileUrls?: Set<string>;
  toolCalls: number;
  previewCalls: number;
  /** Result of the most recent successful query, attached to the answer. */
  lastPreview: ReportAiPreviewSummary | null;
  lastVisualization: VisualizationSnapshot | null;
  /** Match ids from the most recent query that support a two-team card. */
  lastMatchIds: Set<string>;
  /** Every match id in the most recent query, including card-ineligible modes. */
  lastQueryMatchIds: Set<RiotMatchId>;
  /** Exact participant pairs returned by the most recent participant query. */
  lastQueryLoadoutPairs: Set<string>;
  /** Last successful `review_match` this turn, for automatic card attachment. */
  reviewedMatch?: ReviewedMatch | null | undefined;
  /** Skills loaded this turn, so result messages can stop nudging. */
  loadedSkills: Set<string>;
};

type ExploreToolsOptions = {
  params: ExploreAgentParams;
  state: RunState;
  skillOptions: ExploreSkillOptions;
  dareCapability: DareExploreCapability | null;
  daresEnabled: boolean;
  challengesEnabled: boolean;
  creationCapability: CreationCapability | null;
  riotHistoryEnabled: boolean;
  clashEnabled: boolean;
  hallCapability: HallExploreCapability | null;
};

export function createExploreTools(options: ExploreToolsOptions) {
  const {
    params,
    state,
    skillOptions,
    dareCapability,
    daresEnabled,
    challengesEnabled,
    creationCapability,
    riotHistoryEnabled,
    clashEnabled,
    hallCapability,
  } = options;
  const track: ToolTracker = createTrackedToolRunner({
    maxCalls: EXPLORE_MAX_TOOL_CALLS,
    limitMessage: "This question used too many steps. Try a simpler one.",
    counter: state,
    metric: scoutExploreToolCallsTotal,
  });

  /**
   * Who a name means, before a query is spent on it.
   *
   * `player('…')` resolves the same way at execution, so this is not required
   * for correctness — it exists so the agent can disambiguate a name that
   * matches two people, and can tell the reader which accounts an answer
   * folded together. Its output deliberately carries PUUIDs for the model's
   * own reasoning only; they never reach query text, which is what the
   * `player('…')` call form is for.
   */
  const resolvePlayer = tool({
    description:
      "Find out who a name refers to before querying: accepts a Scout alias, a Riot ID, or a game name, and returns each matching person with every account and past Riot ID they have used. Use the returned displayName inside player('…'). Pass the same servers the query will use, so a server nickname resolves where it will run.",
    inputSchema: z
      .object({
        query: z.string().min(1).max(100),
        servers: QueryServersSchema,
      })
      .strict(),
    outputSchema: z
      .object({
        candidates: z.array(
          z.object({
            displayName: z.string(),
            riotIds: z.array(z.string()),
            accounts: z.number(),
            games: z.number(),
            firstSeen: z.string(),
            lastSeen: z.string(),
            matchedBy: z.enum(["alias", "riot_id"]),
            profileUrl: z.string().nullable(),
          }),
        ),
        message: z.string(),
      })
      .strict(),
    execute: (inputData) =>
      track("resolve_player", async () => {
        const turn = resolveTurnScope(inputData.servers, params.guildIds);
        if (!turn.ok) {
          return { candidates: [], message: turn.message };
        }
        const found = await resolvePlayerIdentities({
          query: inputData.query,
          guildIds: turn.guildIds,
          match: "fuzzy",
          abortSignal: params.abortSignal,
          population: turn.population,
        });
        const candidates = await Promise.all(
          found.map(async (identity) => {
            const profile = await prisma.player.findFirst({
              where: {
                serverId: { in: params.guildIds },
                accounts: { some: { puuid: { in: identity.puuids } } },
              },
              select: { id: true },
              orderBy: { id: "asc" },
            });
            const profileUrl =
              profile === null ? null : `/app/players/${profile.id.toString()}`;
            if (profileUrl !== null)
              state.authorizedProfileUrls?.add(profileUrl);
            return {
              displayName: identity.displayName,
              riotIds: identity.riotIds,
              accounts: identity.puuids.length,
              games: identity.games,
              firstSeen: identity.firstSeen,
              lastSeen: identity.lastSeen,
              matchedBy: identity.matchedBy,
              profileUrl,
            };
          }),
        );
        const isMultiName =
          found.length > 1 &&
          found.every((identity) => identity.multiNameMatch === true);
        return {
          candidates,
          message:
            found.length === 0
              ? `No player matches "${inputData.query}". Say the data does not cover them rather than guessing at a similar name.`
              : found.length === 1
                ? `One match. Use player(${quoteScoutQlString(found[0]?.displayName ?? inputData.query)}) in the query.`
                : isMultiName
                  ? `${found.length.toString()} tracked players matched from "${inputData.query}": ${found.map((identity) => `player(${quoteScoutQlString(identity.displayName)})`).join(", ")}. Use each player('…') separately in the query.`
                  : `${found.length.toString()} people match. Do not query yet: list the candidates with their Riot IDs, games and last-played dates, and offer up to three (most games first) as followUps repeating the user's question with the candidate's full Riot ID, so picking one resolves the name in this conversation.`,
        };
      }),
  });

  const runReportQuery = tool({
    description:
      "Run a valid ScoutQL query and return the resulting rows: over all ingested match data, or, with servers, over those servers' tracked players. Every statistic you state must come from a result of this tool.",
    inputSchema: z
      .object({ queryText: ReportQueryTextSchema, servers: QueryServersSchema })
      .strict(),
    outputSchema: QueryResultToolOutputSchema,
    execute: (inputData) =>
      track("run_report_query", async () => {
        state.previewCalls++;
        if (state.previewCalls > EXPLORE_MAX_PREVIEW_CALLS) {
          throw new Error("This question ran too many queries.");
        }
        const validation = validateQuery(inputData.queryText);
        if (!validation.ok || validation.formattedQueryText === null) {
          return {
            ok: false,
            message: validation.message,
            formattedQueryText: null,
            preview: null,
          };
        }
        const turn = resolveTurnScope(inputData.servers, params.guildIds);
        if (!turn.ok) {
          return {
            ok: false,
            message: turn.message,
            formattedQueryText: null,
            preview: null,
          };
        }

        let source: ScoutQlSource | null = null;
        // Held on an object rather than a bare `let`: the assignment happens
        // inside `onPlan`, so a plain local narrows to `null` for the reader
        // below and the comparison lints as always-true.
        const planFacts: { plan: ScoutQlPlan | null } = { plan: null };
        const result = await executeReportQuery({
          prisma,
          scope: turn.scope,
          askerGuildIds: turn.guildIds,
          population: turn.population,
          queryText: validation.formattedQueryText,
          rowLimitCeiling: EXPLORE_MODEL_PREVIEW_MAX_ROWS,
          abortSignal: params.abortSignal,
          onPlan: (plan) => {
            source = plan.source;
            planFacts.plan = plan;
          },
        }).catch((error: unknown) => {
          // A scope the model chose that the source cannot serve is its
          // mistake to correct, not a failure: say how. A bare error made it
          // retry the same call until the turn gave up.
          if (error instanceof ScopeRefusedError) {
            return {
              refused: `${error.message} Run it again with servers null.`,
            };
          }
          // Too wide a global scan: the fix is a narrower window, not a retry.
          if (error instanceof ScanBudgetExceededError) {
            return { refused: error.message };
          }
          throw error;
        });
        if ("refused" in result) {
          return {
            ok: false,
            message: result.refused,
            formattedQueryText: validation.formattedQueryText,
            preview: null,
          };
        }
        const preview = reportQueryPreviewSummary(result);
        const modelPreview = reportQueryModelPreviewSummary(result);
        state.lastPreview = preview;
        state.lastVisualization = result.visualization ?? null;
        state.lastQueryMatchIds = matchIdsInPreview(preview, source);
        state.lastQueryLoadoutPairs = loadoutPairsInPreview(
          modelPreview,
          source,
        );
        const cardSupportRows = await fetchMatchSupport({
          matchIds: [...state.lastQueryMatchIds],
          abortSignal: params.abortSignal,
        });
        state.lastMatchIds = new Set(
          cardSupportRows
            .filter((row) =>
              isExploreMatchSnapshotSupported(row.queue_id, row.game_mode),
            )
            .map((row) => row.match_id),
        );

        await params.emit({
          type: "preview",
          preview,
          visualization: result.visualization ?? null,
        });
        const emptyReason =
          preview.rowsReturned === 0 && planFacts.plan !== null
            ? emptyResultReason(planFacts.plan, {
                serverScoped: turn.scope.kind !== "global",
                rowsScanned: preview.rowsScanned,
              })
            : null;
        return {
          ok: true,
          message: [
            preview.rowsReturned === 0
              ? [
                  `No rows matched after scanning ${preview.rowsScanned.toString()} rows. The data does not cover this — say so rather than estimating.`,
                  ...(emptyReason === null ? [] : [emptyReason]),
                ].join(" ")
              : `Returned ${preview.rowsReturned.toString()} rows after scanning ${preview.rowsScanned.toString()} rows.`,
            state.lastMatchIds.size === 0
              ? "This query has no supported match cards. Set matchCards to []."
              : `For this query, cards may use only these match_id values: ${[...state.lastMatchIds].join(", ")}.`,
            state.lastQueryLoadoutPairs.size === 0
              ? "This query has no eligible loadout cards. Set loadoutCards to []."
              : `For this query, loadoutCards may use only these exact (match_id, puuid) pairs: ${describeExploreLoadoutPairs(state.lastQueryLoadoutPairs)}.`,
            ...(state.loadedSkills.has("visualization")
              ? []
              : [
                  "Before attaching a visualization, load the visualization skill.",
                ]),
          ].join(" "),
          formattedQueryText: validation.formattedQueryText,
          preview: modelPreview,
        };
      }),
  });

  // The system prompt carries the full language reference, so the
  // `get_report_language` reference tool is not registered here.
  return registerExploreToolContracts({
    ...createMatchReviewTools(params, track, (review) => {
      state.reviewedMatch = review;
    }),
    ...(exploreAnalysisEnabled() ? createAnalysisTools(params, track) : {}),
    load_skill: createLoadSkillTool({
      skills: enabledExploreSkills(skillOptions),
      context: {
        surface: params.surface,
      },
      track,
      onLoaded: (name) => {
        state.loadedSkills.add(name);
      },
    }),
    resolve_player: resolvePlayer,
    list_my_servers: createListMyServersTool({
      db: prisma,
      guildIds: params.guildIds,
      track,
    }),
    validate_report_query: createValidateTool(track),
    run_report_query: runReportQuery,
    format_report_query: createFormatTool(track),
    ...createLeagueExploreTools({
      abortSignal: params.abortSignal,
      requesterId: params.requesterId,
      guildIds: params.guildIds,
      riotHistoryEnabled,
      eligibleTimelineMatchIds: () => state.lastQueryMatchIds,
      track,
    }),
    ...createGatedExploreTools({
      dareCapability,
      daresEnabled,
      challengesEnabled,
      creationCapability,
      hallCapability,
      requesterId: params.requesterId,
      guildIds: params.guildIds,
      conversationId: params.conversationId,
      originChannelId: params.originChannelId,
      track,
    }),
    ...(clashEnabled
      ? createClashExploreTools({
          guildIds: params.guildIds,
          track,
        })
      : {}),
    ...(params.coach === undefined || params.coach === null
      ? {}
      : createGameStateTools({ context: params.coach, track })),
  });
}
