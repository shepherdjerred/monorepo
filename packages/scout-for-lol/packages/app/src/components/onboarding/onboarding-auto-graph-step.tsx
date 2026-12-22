import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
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
import type { ExistingSubSummary } from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";
import { AutoGraphSuggestionsCard } from "#src/components/onboarding/onboarding-auto-graph-suggestions.tsx";
import { useAutoGraphOnboarding } from "#src/components/onboarding/use-auto-graph-onboarding.ts";
import { ServerFormError } from "#src/components/semantic-form.tsx";
import { regionLabel } from "#src/lib/regions.ts";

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
  const firstChannel = props.channels[0];
  const state = useAutoGraphOnboarding({
    guildId: props.guildId,
    initialChannelId: firstChannel?.id ?? null,
    discordId: props.discordId,
    existingSubs: props.existingSubs,
    onAdded: props.onAdded,
  });

  if (firstChannel === undefined) {
    return (
      <OnboardingShell
        step="auto-graph"
        title="Automatic squad setup"
        description="Enter your Riot ID and Scout will find the friends you play with."
        onSkip={props.onSkip}
      >
        <OnboardingNoChannels onBack={props.onBack} />
      </OnboardingShell>
    );
  }

  const effectiveChannelId: DiscordChannelId =
    state.selectedChannelId ?? firstChannel.id;

  return (
    <OnboardingShell
      step="auto-graph"
      title="Automatic squad setup"
      description="Enter your Riot ID to start tracking yourself and automatically find the friends you play with."
      onSkip={props.onSkip}
    >
      <div className="space-y-4">
        <AutoGraphSeedForm
          guildId={props.guildId}
          channels={props.channels}
          channelId={effectiveChannelId}
          region={state.region}
          riotId={state.riotId}
          regionNotice={state.regionNotice}
          excludeAram={state.excludeAram}
          formError={state.formError}
          isBusy={state.isBusy}
          isTrackingInitial={state.isTrackingInitial}
          hasTrackedSeeds={state.trackedSeeds.length > 0}
          onChannelChange={state.setSelectedChannelId}
          onExcludeAramChange={state.setExcludeAram}
          onRegionChange={state.setRegion}
          onRiotIdChange={state.setRiotId}
          onRegionNoticeChange={state.setRegionNotice}
          onSubmit={() => {
            void state.handleSeedSubmit(effectiveChannelId);
          }}
        />

        <ServerFormError error={state.scanNotice} />

        {state.trackedSeeds.length > 0 && (
          <Card>
            <CardContent className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  Tracking {state.trackedSeeds.length.toString()} player
                  {state.trackedSeeds.length === 1 ? "" : "s"}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {state.trackedSeeds.map((seed) => (
                  <Badge key={seed.puuid} variant="secondary">
                    {seed.alias} · {regionLabel(seed.region)}
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {state.scanStatus !== null && (
          <Card>
            <CardContent className="flex items-center gap-3 p-4">
              <Spinner />
              <p className="text-sm text-scout-subtle" role="status">
                {state.scanStatus}
              </p>
            </CardContent>
          </Card>
        )}

        <AutoGraphSuggestionsCard
          suggestions={state.suggestions}
          selectedPuuids={state.selectedPuuids}
          addingPuuids={state.addingPuuids}
          isBusy={state.isBusy}
          onToggleSelected={state.toggleSelected}
          onAddSuggestions={(targets) => {
            void state.addSuggestions(effectiveChannelId, targets);
          }}
        />

        <div className="flex items-center justify-between pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={state.isBusy}
            onClick={props.onBack}
          >
            ← Back
          </Button>
          <Button
            type="button"
            variant={state.trackedSeeds.length > 0 ? "default" : "outline"}
            disabled={state.isBusy}
            onClick={props.onContinue}
          >
            {state.trackedSeeds.length > 0 ? "Done" : "Skip for now"}
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
}
