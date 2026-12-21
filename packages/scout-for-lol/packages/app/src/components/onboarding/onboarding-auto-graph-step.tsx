import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  DiscordAccountIdSchema,
  RiotIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { Badge } from "@scout-for-lol/design-system/components/badge";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Card,
  CardContent,
} from "@scout-for-lol/design-system/components/card";
import { Spinner } from "@scout-for-lol/design-system/components/spinner";
import { OnboardingNoChannels } from "#src/components/onboarding/onboarding-no-channels.tsx";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";
import { AutoGraphSeedForm } from "#src/components/onboarding/onboarding-auto-graph-form.tsx";
import {
  buildExcludeAramFilters,
  classifySuggestionAddResult,
  mergeSuggestions,
  resolveSeedFromAddResult,
  type ExistingSubSummary,
  type GraphSuggestion,
  type SeedAccount,
} from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";
import { AutoGraphSuggestionsCard } from "#src/components/onboarding/onboarding-auto-graph-suggestions.tsx";
import { ServerFormError } from "#src/components/semantic-form.tsx";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { regionLabel, type RegionValue } from "#src/lib/regions.ts";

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

/**
 * Automatic Setup step: tracks the user's account in the selected channel,
 * scans up to 50 recent games via `player.expandSocialGraph`, and iteratively
 * expands the social graph as teammates are added (passing `seenMatchIds` so
 * shared matches are never re-fetched).
 */
export function OnboardingAutoGraphStep(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  discordId: string;
  existingSubs: readonly ExistingSubSummary[];
  onAdded: () => void;
  onContinue: () => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const trpc = useTRPC();
  const [selectedChannelId, setSelectedChannelId] =
    useState<DiscordChannelId | null>(props.channels[0]?.id ?? null);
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

  const firstChannel = props.channels[0];
  if (firstChannel === undefined) {
    return (
      <OnboardingShell
        step="auto-graph"
        title="Automatic squad setup"
        description="Track your account and scan your last 50 games to find teammates automatically."
        onSkip={props.onSkip}
      >
        <OnboardingNoChannels onBack={props.onBack} />
      </OnboardingShell>
    );
  }

  const effectiveChannelId: DiscordChannelId =
    selectedChannelId ?? firstChannel.id;

  async function runGraphExpansion(
    newSeeds: readonly SeedAccount[],
    currentSeenIds: readonly string[],
    currentTrackedPuuids: ReadonlySet<string>,
    label: string,
  ): Promise<void> {
    if (newSeeds.length === 0) return;
    setScanStatus(label);
    setScanNotice(null);
    try {
      const result = await expandMutation.mutateAsync({
        guildId: props.guildId,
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

      if (result.kind === "riot-unavailable") {
        setScanNotice(
          "Couldn't reach Riot match history right now. You can retry scanning or finish setup and add friends later.",
        );
        return;
      }
      if (result.kind === "no-matches") {
        setScanNotice(
          "No recent matches found yet. Once games are played, Scout will start posting reports automatically.",
        );
        return;
      }

      setSeenMatchIds([
        ...new Set([...currentSeenIds, ...result.scannedMatchIds]),
      ]);
      setSuggestions((prev) =>
        mergeSuggestions(prev, result.suggestions, currentTrackedPuuids),
      );
      if (result.budgetExhausted) {
        setScanNotice(
          "Hit the per-hop scan limit to protect Riot rate limits — add teammates below to keep expanding.",
        );
      }
    } catch (error) {
      setScanNotice(
        error instanceof Error
          ? error.message
          : "Failed to scan recent matches.",
      );
    } finally {
      setScanStatus(null);
    }
  }

  async function handleSeedSubmit(): Promise<void> {
    setFormError(null);
    const parsedRiotId = RiotIdSchema.safeParse(riotId.trim());
    if (!parsedRiotId.success) {
      setFormError("Enter a Riot ID in the form Name#TAG (e.g. Faker#KR1).");
      return;
    }

    const discordUserParsed = DiscordAccountIdSchema.safeParse(props.discordId);
    const filters = excludeAram ? buildExcludeAramFilters() : null;

    try {
      const result = await addMutation.mutateAsync({
        guildId: props.guildId,
        channelId: effectiveChannelId,
        region,
        riotId: riotId.trim(),
        alias: parsedRiotId.data.game_name,
        ...(discordUserParsed.success
          ? { discordUserId: discordUserParsed.data }
          : {}),
        filters,
      });

      const outcome = resolveSeedFromAddResult(result, props.existingSubs);
      if (outcome.notifyAdded) props.onAdded();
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
        new Set(nextSeeds.map((item) => item.puuid)),
        `Scanning ${outcome.seed.alias}'s last 50 games for teammates…`,
      );
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Failed to track account.",
      );
    }
  }

  async function submitSuggestionBatch(
    targets: readonly GraphSuggestion[],
  ): Promise<{ newlyTracked: SeedAccount[]; addedSet: Set<string> }> {
    const filters = excludeAram ? buildExcludeAramFilters() : null;
    const newlyTracked: SeedAccount[] = [];
    const addedSet = new Set<string>();
    for (const suggestion of targets) {
      const result = await addMutation.mutateAsync({
        guildId: props.guildId,
        channelId: effectiveChannelId,
        region: suggestion.region,
        riotId: suggestion.riotId,
        alias: suggestion.suggestedAlias,
        filters,
      });
      const outcome = classifySuggestionAddResult(result, suggestion);
      if (outcome.seed !== undefined) newlyTracked.push(outcome.seed);
      if (outcome.removeFromList) addedSet.add(suggestion.puuid);
      if (outcome.error !== undefined) setFormError(outcome.error);
      if (outcome.stopBatch) break;
    }
    return { newlyTracked, addedSet };
  }

  async function addSuggestions(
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
      batchResult = await submitSuggestionBatch(targets);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Failed to add teammates.",
      );
    } finally {
      setAddingPuuids((prev) => removeFromSet(prev, targetPuuids));
    }

    const { newlyTracked, addedSet } = batchResult;
    if (addedSet.size > 0) {
      props.onAdded();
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
        new Set(nextSeeds.map((item) => item.puuid)),
        `Scanning ${names}'s games to discover mutual friends…`,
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

  const isBusy = addMutation.isPending || expandMutation.isPending;

  return (
    <OnboardingShell
      step="auto-graph"
      title="Automatic squad setup"
      description="Enter your Riot ID — Scout tracks you, scans your last 50 games, and surfaces your squad automatically."
      onSkip={props.onSkip}
    >
      <div className="space-y-4">
        <AutoGraphSeedForm
          guildId={props.guildId}
          channels={props.channels}
          channelId={effectiveChannelId}
          region={region}
          riotId={riotId}
          regionNotice={regionNotice}
          excludeAram={excludeAram}
          formError={formError}
          isBusy={isBusy}
          isTrackingInitial={addMutation.isPending && trackedSeeds.length === 0}
          hasTrackedSeeds={trackedSeeds.length > 0}
          onChannelChange={setSelectedChannelId}
          onExcludeAramChange={setExcludeAram}
          onRegionChange={setRegion}
          onRiotIdChange={setRiotId}
          onRegionNoticeChange={setRegionNotice}
          onSubmit={() => {
            void handleSeedSubmit();
          }}
        />

        <ServerFormError error={scanNotice} />

        {trackedSeeds.length > 0 && (
          <Card>
            <CardContent className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  Tracking {trackedSeeds.length.toString()} player
                  {trackedSeeds.length === 1 ? "" : "s"} in this setup
                </p>
                <span className="text-xs text-scout-subtle">
                  {seenMatchIds.length.toString()} match
                  {seenMatchIds.length === 1 ? "" : "es"} scanned
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {trackedSeeds.map((seed) => (
                  <Badge key={seed.puuid} variant="secondary">
                    {seed.alias} · {regionLabel(seed.region)}
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {scanStatus !== null && (
          <Card>
            <CardContent className="flex items-center gap-3 p-4">
              <Spinner />
              <p className="text-sm text-scout-subtle" role="status">
                {scanStatus}
              </p>
            </CardContent>
          </Card>
        )}

        <AutoGraphSuggestionsCard
          suggestions={suggestions}
          selectedPuuids={selectedPuuids}
          addingPuuids={addingPuuids}
          isBusy={isBusy}
          onToggleSelected={toggleSelected}
          onAddSuggestions={(targets) => {
            void addSuggestions(targets);
          }}
        />

        <div className="flex items-center justify-between pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={isBusy}
            onClick={props.onBack}
          >
            ← Back
          </Button>
          <Button
            type="button"
            variant={trackedSeeds.length > 0 ? "default" : "outline"}
            disabled={isBusy}
            onClick={props.onContinue}
          >
            {trackedSeeds.length > 0 ? "Done" : "Skip for now"}
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
}
