import {
  LeaguePuuidSchema,
  QueueTypeSchema,
  RegionSchema,
  type LeaguePuuid,
  type Region,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type ExpandResult = RouterOutputs["player"]["expandSocialGraph"];
export type GraphSuggestion = Extract<
  ExpandResult,
  { kind: "ok" }
>["suggestions"][number];
export type AddSubResult = RouterOutputs["subscription"]["add"];

export type SeedAccount = {
  puuid: LeaguePuuid;
  region: Region;
  alias: string;
};

export type ExistingSubSummary = {
  alias: string;
  accounts: readonly { puuid: LeaguePuuid; region: string }[];
};

export function buildExcludeAramFilters(): SubscriptionFilterSpec {
  const nonAramQueues = QueueTypeSchema.options.filter(
    (queue) => !queue.includes("aram"),
  );
  return {
    version: 1,
    filters: [{ type: "queue", queues: nonAramQueues }],
  };
}

function rankWeight(suggestion: GraphSuggestion): number {
  const extraFriends = Math.max(0, suggestion.sharedWithCount - 1);
  const breadthBoost =
    suggestion.gamesTogether >= 2 ? extraFriends * 4 : extraFriends;
  return (
    suggestion.gamesTogether * (2 + suggestion.sharedWithCount) + breadthBoost
  );
}

function combineSuggestionPair(
  current: GraphSuggestion,
  incoming: GraphSuggestion,
): GraphSuggestion {
  const latest =
    incoming.lastPlayedMs >= current.lastPlayedMs ? incoming : current;
  const combinedAliases = [
    ...new Set([...current.sharedWithAliases, ...incoming.sharedWithAliases]),
  ].toSorted((a, b) => a.localeCompare(b));
  return {
    ...latest,
    gamesTogether: current.gamesTogether + incoming.gamesTogether,
    sharedWithAliases: combinedAliases,
    sharedWithCount: Math.max(
      combinedAliases.length,
      current.sharedWithCount,
      incoming.sharedWithCount,
    ),
    lastPlayedMs: Math.max(current.lastPlayedMs, incoming.lastPlayedMs),
  };
}

export function mergeSuggestions(
  previous: readonly GraphSuggestion[],
  incoming: readonly GraphSuggestion[],
  excludePuuids: ReadonlySet<string>,
): GraphSuggestion[] {
  const merged = new Map<string, GraphSuggestion>();
  for (const candidate of [...previous, ...incoming]) {
    if (excludePuuids.has(candidate.puuid)) continue;
    const prior = merged.get(candidate.puuid);
    merged.set(
      candidate.puuid,
      prior === undefined ? candidate : combineSuggestionPair(prior, candidate),
    );
  }
  return [...merged.values()]
    .toSorted(
      (a, b) =>
        rankWeight(b) - rankWeight(a) ||
        b.sharedWithCount - a.sharedWithCount ||
        b.gamesTogether - a.gamesTogether ||
        b.lastPlayedMs - a.lastPlayedMs ||
        a.puuid.localeCompare(b.puuid),
    )
    .slice(0, 25);
}

function findExistingSeed(
  existingSubs: readonly ExistingSubSummary[],
  alias: string,
): SeedAccount | null {
  const account = existingSubs.find((sub) => sub.alias === alias)?.accounts[0];
  if (account === undefined) return null;
  const parsedRegion = RegionSchema.safeParse(account.region);
  if (!parsedRegion.success) return null;
  return {
    puuid: LeaguePuuidSchema.parse(account.puuid),
    region: parsedRegion.data,
    alias,
  };
}

export type SeedAddOutcome =
  | { kind: "seed"; seed: SeedAccount; notifyAdded: boolean }
  | { kind: "error"; message: string; notifyAdded: boolean };

export function resolveSeedFromAddResult(
  result: AddSubResult,
  existingSubs: readonly ExistingSubSummary[],
): SeedAddOutcome {
  switch (result.kind) {
    case "created":
      return {
        kind: "seed",
        notifyAdded: true,
        seed: {
          puuid: LeaguePuuidSchema.parse(result.account.puuid),
          region: RegionSchema.parse(result.account.region),
          alias: result.player.alias,
        },
      };
    case "account-already-subscribed": {
      const seed = findExistingSeed(existingSubs, result.existingPlayerAlias);
      return seed === null
        ? {
            kind: "error",
            notifyAdded: false,
            message: `That account is already tracked as "${result.existingPlayerAlias}".`,
          }
        : { kind: "seed", notifyAdded: false, seed };
    }
    case "subscription-already-exists": {
      const seed = findExistingSeed(existingSubs, result.playerAlias);
      return seed === null
        ? {
            kind: "error",
            notifyAdded: true,
            message: "Account is tracked, but no match history seed was found.",
          }
        : { kind: "seed", notifyAdded: true, seed };
    }
    case "riot-id-not-found":
      return {
        kind: "error",
        notifyAdded: false,
        message: `Riot ID not found: ${result.message}`,
      };
    case "subscription-limit-reached":
      return {
        kind: "error",
        notifyAdded: false,
        message: `Subscription limit reached (${result.current.toString()}/${result.max.toString()}).`,
      };
    case "account-limit-reached":
      return {
        kind: "error",
        notifyAdded: false,
        message: `Account limit reached (${result.current.toString()}/${result.max.toString()}).`,
      };
    case "internal-error":
      return { kind: "error", notifyAdded: false, message: result.message };
  }
}

export type SuggestionAddOutcome = {
  seed?: SeedAccount;
  removeFromList: boolean;
  stopBatch: boolean;
  error?: string;
};

export function classifySuggestionAddResult(
  result: AddSubResult,
  suggestion: GraphSuggestion,
): SuggestionAddOutcome {
  switch (result.kind) {
    case "created":
      return {
        seed: {
          puuid: LeaguePuuidSchema.parse(result.account.puuid),
          region: RegionSchema.parse(result.account.region),
          alias: result.player.alias,
        },
        removeFromList: true,
        stopBatch: false,
      };
    case "account-already-subscribed":
    case "subscription-already-exists":
      return { removeFromList: true, stopBatch: false };
    case "subscription-limit-reached":
      return {
        removeFromList: false,
        stopBatch: true,
        error: `Subscription limit reached (${result.current.toString()}/${result.max.toString()}).`,
      };
    case "account-limit-reached":
      return {
        removeFromList: false,
        stopBatch: true,
        error: `Account limit reached (${result.current.toString()}/${result.max.toString()}).`,
      };
    case "riot-id-not-found":
      return {
        removeFromList: false,
        stopBatch: false,
        error: `Could not add ${suggestion.riotId}: ${result.message}`,
      };
    case "internal-error":
      return { removeFromList: false, stopBatch: false, error: result.message };
  }
}
