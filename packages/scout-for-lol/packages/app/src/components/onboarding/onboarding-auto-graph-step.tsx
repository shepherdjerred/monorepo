import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Spinner } from "@scout-for-lol/design-system/components/spinner";
import { OnboardingNoChannels } from "#src/components/onboarding/onboarding-no-channels.tsx";
import {
  OnboardingShell,
  type OnboardingServer,
} from "#src/components/onboarding/onboarding-shell.tsx";
import { AutoGraphSeedForm } from "#src/components/onboarding/onboarding-auto-graph-form.tsx";
import type { ExistingSubSummary } from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";
import { AutoGraphSuggestionsCard } from "#src/components/onboarding/onboarding-auto-graph-suggestions.tsx";
import { useAutoGraphOnboarding } from "#src/components/onboarding/use-auto-graph-onboarding.ts";
import { ServerFormError } from "#src/components/semantic-form.tsx";
import { regionLabel } from "#src/lib/regions.ts";

/**
 * "Who are you?": tracks the user's account in the selected channel, scans up
 * to 50 recent games via `player.expandSocialGraph`, and iteratively expands
 * the social graph as teammates are added (passing `seenMatchIds` so shared
 * matches are never re-fetched). The other way out is adding people by hand.
 */
export function OnboardingAutoGraphStep(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  discordId: string;
  /** A linked account's Riot ID, filled in to start with. */
  initialRiotId?: string | undefined;
  server?: OnboardingServer | undefined;
  existingSubs: readonly ExistingSubSummary[];
  onAdded: () => void;
  onFind: () => void;
  onAddMyself: () => void;
  onContinue: () => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const firstChannel = props.channels[0];
  const state = useAutoGraphOnboarding({
    guildId: props.guildId,
    initialChannelId: firstChannel?.id ?? null,
    initialRiotId: props.initialRiotId ?? "",
    discordId: props.discordId,
    existingSubs: props.existingSubs,
    onAdded: props.onAdded,
  });
  const tracked = state.trackedSeeds.length;

  return (
    <OnboardingShell
      title="Who are you?"
      lead="Scout will find the people you play with."
      server={
        props.server === undefined
          ? undefined
          : {
              name: props.server.name,
              // A save in flight must land before the server can change.
              onChange: () => {
                if (!state.isBusy) props.server?.onChange();
              },
            }
      }
      onSkip={props.onSkip}
    >
      {firstChannel === undefined ? (
        <OnboardingNoChannels onBack={props.onBack} />
      ) : (
        <Panel className="p-5 sm:p-9">
          <AutoGraphSeedForm
            guildId={props.guildId}
            channels={props.channels}
            channelId={state.selectedChannelId ?? firstChannel.id}
            region={state.region}
            riotId={state.riotId}
            regionNotice={state.regionNotice}
            excludeAram={state.excludeAram}
            formError={state.formError}
            isBusy={state.isBusy}
            isTrackingInitial={state.isTrackingInitial}
            hasTrackedSeeds={tracked > 0}
            onChannelChange={state.setSelectedChannelId}
            onExcludeAramChange={state.setExcludeAram}
            onRegionChange={state.setRegion}
            onRiotIdChange={state.setRiotId}
            onRegionNoticeChange={state.setRegionNotice}
            onAddMyself={props.onAddMyself}
            onSubmit={() => {
              props.onFind();
              void state.handleSeedSubmit(
                state.selectedChannelId ?? firstChannel.id,
              );
            }}
          />
        </Panel>
      )}

      <ServerFormError error={state.scanNotice} />

      {tracked > 0 && (
        <p className="m-0 font-semibold" role="status">
          Tracking{" "}
          {state.trackedSeeds
            .map((seed) => `${seed.alias} (${regionLabel(seed.region)})`)
            .join(", ")}
        </p>
      )}

      {state.scanStatus !== null && (
        <Panel className="flex items-center gap-3 p-5">
          <Spinner />
          <p className="m-0 text-scout-subtle" role="status">
            {state.scanStatus}
          </p>
        </Panel>
      )}

      {state.foundNobody && (
        <Panel className="p-5">
          <p className="m-0 font-display text-2xl font-bold" role="status">
            {tracked > 1 ? "No one else found" : "No teammates found"}
          </p>
        </Panel>
      )}

      {firstChannel === undefined ? null : (
        <AutoGraphSuggestionsCard
          suggestions={state.suggestions}
          addingPuuids={state.addingPuuids}
          isBusy={state.isBusy}
          onAddSuggestions={(targets) => {
            void state.addSuggestions(
              state.selectedChannelId ?? firstChannel.id,
              targets,
            );
          }}
        />
      )}

      {tracked > 0 && (
        <div className="flex justify-end">
          <button
            type="button"
            // Adding people comes first while there is anyone left to add.
            className={chipVariants({
              variant: state.suggestions.length === 0 ? "go" : "default",
            })}
            disabled={state.isBusy}
            onClick={props.onContinue}
          >
            Done
          </button>
        </div>
      )}
    </OnboardingShell>
  );
}
