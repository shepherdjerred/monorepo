import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  DiscordAccountIdSchema,
  RiotIdSchema,
  disambiguateAlias,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import {
  buildExcludeAramFilters,
  classifySuggestionAddResult,
  collectTakenAliases,
  mergeSuggestions,
  resolveSeedFromAddResult,
  type ExistingSubSummary,
  type GraphSuggestion,
  type SeedAccount,
} from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import type { RegionValue } from "#src/lib/regions.ts";

function appendUniqueSeeds(
  existing: readonly SeedAccount[],
  incoming: readonly SeedAccount[],
): SeedAccount[] {
  const next = [...existing];
  for (const seed of incoming) {
    if (!next.some((item) => item.puuid === seed.puuid)) {
      next.push(seed);
    }
  }
  return next;
}

function removeFromSet(
  prev: ReadonlySet<string>,
  toRemove: ReadonlySet<string>,
): Set<string> {
  const next = new Set(prev);
  for (const id of toRemove) next.delete(id);
  return next;
}

function addDuplicateTargetAliases(
  taken: Set<string>,
  targets: readonly GraphSuggestion[],
): void {
  const counts = new Map<string, number>();
  for (const target of targets) {
    counts.set(
      target.suggestedAlias,
      (counts.get(target.suggestedAlias) ?? 0) + 1,
    );
  }
  for (const [alias, count] of counts.entries()) {
    if (count > 1) taken.add(alias);
  }
}

function pickBatchSafeAlias(params: {
  suggestion: GraphSuggestion;
  targets: readonly GraphSuggestion[];
  existingSubs: readonly ExistingSubSummary[];
  trackedSeeds: readonly SeedAccount[];
  claimedInBatch: ReadonlySet<string>;
}): string {
  const taken = collectTakenAliases(
    params.existingSubs,
    params.trackedSeeds,
    params.suggestion.puuid,
  );
  addDuplicateTargetAliases(taken, params.targets);
  for (const alias of params.claimedInBatch) taken.add(alias);
  return disambiguateAlias({
    preferredAlias: params.suggestion.suggestedAlias,
    gameName: params.suggestion.gameName,
    tagLine: params.suggestion.tagLine,
    region: params.suggestion.region,
    takenAliases: taken,
  });
}

async function runSuggestionBatch(params: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  targets: readonly GraphSuggestion[];
  existingSubs: readonly ExistingSubSummary[];
  trackedSeeds: readonly SeedAccount[];
  excludeAram: boolean;
  addSub: (input: {
    guildId: DiscordGuildId;
    channelId: DiscordChannelId;
    region: GraphSuggestion["region"];
    riotId: string;
    alias: string;
    filters: ReturnType<typeof buildExcludeAramFilters> | null;
  }) => Promise<Parameters<typeof classifySuggestionAddResult>[0]>;
  onError: (message: string) => void;
}): Promise<{ newlyTracked: SeedAccount[]; addedSet: Set<string> }> {
  const filters = params.excludeAram ? buildExcludeAramFilters() : null;
  const newlyTracked: SeedAccount[] = [];
  const addedSet = new Set<string>();
  const claimedInBatch = new Set<string>();

  for (const suggestion of params.targets) {
    const safeAlias = pickBatchSafeAlias({
      suggestion,
      targets: params.targets,
      existingSubs: params.existingSubs,
      trackedSeeds: params.trackedSeeds,
      claimedInBatch,
    });
    claimedInBatch.add(safeAlias);

    const result = await params.addSub({
      guildId: params.guildId,
      channelId: params.channelId,
      region: suggestion.region,
      riotId: suggestion.riotId,
      alias: safeAlias,
      filters,
    });
    const outcome = classifySuggestionAddResult(result, suggestion);
    if (outcome.seed !== undefined) {
      newlyTracked.push(outcome.seed);
      claimedInBatch.add(outcome.seed.alias);
    }
    if (outcome.removeFromList) addedSet.add(suggestion.puuid);
    if (outcome.error !== undefined) params.onError(outcome.error);
    if (outcome.stopBatch) break;
  }

  return { newlyTracked, addedSet };
}

function graphExpansionNotice(kind: "riot-unavailable" | "no-matches"): string {
  return kind === "riot-unavailable"
    ? "Match history isn't available right now. You can try again in a moment or finish setup and add friends later."
    : "No recent matches found yet. Once games are played, Scout will start posting reports automatically.";
}

function buildSeedAddInput(params: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  region: RegionValue;
  riotId: string;
  discordId: string;
  excludeAram: boolean;
  existingSubs: readonly ExistingSubSummary[];
  trackedSeeds: readonly SeedAccount[];
}) {
  const parsedRiotId = RiotIdSchema.safeParse(params.riotId.trim());
  if (!parsedRiotId.success) {
    return {
      ok: false as const,
      error: "Enter a Riot ID in the form Name#TAG (e.g. Faker#KR1).",
    };
  }
  const discordUserParsed = DiscordAccountIdSchema.safeParse(params.discordId);
  const safeAlias = disambiguateAlias({
    preferredAlias: parsedRiotId.data.game_name,
    gameName: parsedRiotId.data.game_name,
    tagLine: parsedRiotId.data.tag_line,
    region: params.region,
    takenAliases: collectTakenAliases(params.existingSubs, params.trackedSeeds),
  });
  return {
    ok: true as const,
    input: {
      guildId: params.guildId,
      channelId: params.channelId,
      region: params.region,
      riotId: params.riotId.trim(),
      alias: safeAlias,
      ...(discordUserParsed.success
        ? { discordUserId: discordUserParsed.data }
        : {}),
      filters: params.excludeAram ? buildExcludeAramFilters() : null,
    },
  };
}

export function useAutoGraphOnboarding(params: {
  guildId: DiscordGuildId;
  initialChannelId: DiscordChannelId | null;
  discordId: string;
  existingSubs: readonly ExistingSubSummary[];
  onAdded: () => void;
}) {
  const trpc = useTRPC();
  const [selectedChannelId, setSelectedChannelId] =
    useState<DiscordChannelId | null>(params.initialChannelId);
  const [region, setRegion] = useState<RegionValue>("AMERICA_NORTH");
  const [riotId, setRiotId] = useState("");
  const [regionNotice, setRegionNotice] = useState<string | null>(null);
  const [excludeAram, setExcludeAram] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [trackedSeeds, setTrackedSeeds] = useState<SeedAccount[]>([]);
  const [seenMatchIds, setSeenMatchIds] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<GraphSuggestion[]>([]);
  const [selectedPuuids, setSelectedPuuids] = useState<Set<string>>(new Set());
  const [addingPuuids, setAddingPuuids] = useState<Set<string>>(new Set());
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const addMutation = useMutation(trpc.subscription.add.mutationOptions());
  const expandMutation = useMutation(
    trpc.player.expandSocialGraph.mutationOptions(),
  );

  async function runGraphExpansion(
    newSeeds: readonly SeedAccount[],
    currentSeenIds: readonly string[],
    nextAllSeeds: readonly SeedAccount[],
    label: string,
  ): Promise<void> {
    if (newSeeds.length === 0) return;
    setScanStatus(label);
    setScanNotice(null);
    try {
      const result = await expandMutation.mutateAsync({
        guildId: params.guildId,
        seedAccounts: newSeeds.map((seed) => ({
          puuid: seed.puuid,
          region: seed.region,
          alias: seed.alias,
        })),
        seenMatchIds: [...currentSeenIds],
        matchCountPerSeed: 50,
        maxNewRiotFetches: 60,
        topN: 20,
      });

      if (result.kind === "riot-unavailable" || result.kind === "no-matches") {
        setScanNotice(graphExpansionNotice(result.kind));
        return;
      }

      setSeenMatchIds([
        ...new Set([...currentSeenIds, ...result.scannedMatchIds]),
      ]);
      const trackedPuuids = new Set(nextAllSeeds.map((item) => item.puuid));
      const takenAliases = collectTakenAliases(
        params.existingSubs,
        nextAllSeeds,
      );
      setSuggestions((prev) =>
        mergeSuggestions(prev, result.suggestions, trackedPuuids, takenAliases),
      );
      if (result.budgetExhausted) {
        setScanNotice(
          "Showing your closest teammates so far — add friends below to find more of your squad.",
        );
      }
    } catch (error) {
      setScanNotice(
        error instanceof Error
          ? error.message
          : "Couldn't load teammate suggestions right now.",
      );
    } finally {
      setScanStatus(null);
    }
  }

  async function handleSeedSubmit(channelId: DiscordChannelId): Promise<void> {
    setFormError(null);
    const prepared = buildSeedAddInput({
      guildId: params.guildId,
      channelId,
      region,
      riotId,
      discordId: params.discordId,
      excludeAram,
      existingSubs: params.existingSubs,
      trackedSeeds,
    });
    if (!prepared.ok) {
      setFormError(prepared.error);
      return;
    }

    try {
      const result = await addMutation.mutateAsync(prepared.input);
      const outcome = resolveSeedFromAddResult(result, params.existingSubs);
      if (outcome.notifyAdded) params.onAdded();
      if (outcome.kind === "error") {
        setFormError(outcome.message);
        return;
      }

      const nextSeeds = appendUniqueSeeds(trackedSeeds, [outcome.seed]);
      setTrackedSeeds(nextSeeds);
      setRiotId("");
      await runGraphExpansion(
        [outcome.seed],
        seenMatchIds,
        nextSeeds,
        `Finding friends ${outcome.seed.alias} plays with…`,
      );
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Failed to track account.",
      );
    }
  }

  async function addSuggestions(
    channelId: DiscordChannelId,
    targets: readonly GraphSuggestion[],
  ): Promise<void> {
    if (targets.length === 0) return;
    setFormError(null);
    const targetPuuids = new Set(targets.map((target) => target.puuid));
    setAddingPuuids((prev) => new Set([...prev, ...targetPuuids]));

    let batchResult: { newlyTracked: SeedAccount[]; addedSet: Set<string> } = {
      newlyTracked: [],
      addedSet: new Set<string>(),
    };
    try {
      batchResult = await runSuggestionBatch({
        guildId: params.guildId,
        channelId,
        targets,
        existingSubs: params.existingSubs,
        trackedSeeds,
        excludeAram,
        addSub: (input) => addMutation.mutateAsync(input),
        onError: setFormError,
      });
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Failed to add teammates.",
      );
    } finally {
      setAddingPuuids((prev) => removeFromSet(prev, targetPuuids));
    }

    const { newlyTracked, addedSet } = batchResult;
    if (addedSet.size > 0) {
      params.onAdded();
      setSuggestions((prev) =>
        prev.filter((item) => !addedSet.has(item.puuid)),
      );
      setSelectedPuuids((prev) => removeFromSet(prev, addedSet));
    }
    if (newlyTracked.length > 0) {
      const nextSeeds = appendUniqueSeeds(trackedSeeds, newlyTracked);
      setTrackedSeeds(nextSeeds);
      const names = newlyTracked.map((seed) => seed.alias).join(", ");
      await runGraphExpansion(
        newlyTracked,
        seenMatchIds,
        nextSeeds,
        `Finding more friends through ${names}…`,
      );
    }
  }

  function toggleSelected(puuid: string, checked: boolean): void {
    setSelectedPuuids((prev) => {
      const next = new Set(prev);
      if (checked) next.add(puuid);
      else next.delete(puuid);
      return next;
    });
  }

  return {
    selectedChannelId,
    setSelectedChannelId,
    region,
    setRegion,
    riotId,
    setRiotId,
    regionNotice,
    setRegionNotice,
    excludeAram,
    setExcludeAram,
    formError,
    trackedSeeds,
    suggestions,
    selectedPuuids,
    addingPuuids,
    scanStatus,
    scanNotice,
    isBusy: addMutation.isPending || expandMutation.isPending,
    isTrackingInitial: addMutation.isPending && trackedSeeds.length === 0,
    handleSeedSubmit,
    addSuggestions,
    toggleSelected,
  };
}
