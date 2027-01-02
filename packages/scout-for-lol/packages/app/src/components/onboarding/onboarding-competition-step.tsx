import type { DiscordGuildId, DiscordChannelId } from "@scout-for-lol/data";
import { useState } from "react";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { CompetitionBuilder } from "#src/components/competition/competition-builder.tsx";
import { OnboardingStepFrame } from "#src/components/onboarding/onboarding-step-frame.tsx";
import { useUnsavedFormTransition } from "#src/hooks/use-unsaved-form.tsx";
import { CompetitionKindSchema } from "#src/lib/competitions/new-competition.ts";
import type { PickerChannel } from "#src/lib/server/manage.ts";

const TITLE = "Start a competition";

export function OnboardingCompetitionStep(props: {
  guildId: DiscordGuildId;
  channels: (PickerChannel & { id: DiscordChannelId })[];
  /** The channel picked earlier in setup. */
  preferredChannelId?: DiscordChannelId | undefined;
  exampleId: string | null;
  onCreated: (competitionId: number) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const example = CompetitionKindSchema.safeParse(props.exampleId);
  const [builderDirty, setBuilderDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  // While the create request is in flight, step navigation is refused: the
  // competition may already exist, and leaving now would orphan it.
  const transition = useUnsavedFormTransition(builderDirty, creating);

  return (
    <OnboardingStepFrame
      title={TITLE}
      hasChannels={props.channels.length > 0}
      onBack={() => {
        transition.request(props.onBack);
      }}
      onSkip={() => {
        transition.request(props.onSkip);
      }}
    >
      <div className="grid gap-3">
        <CompetitionBuilder
          guildId={props.guildId}
          channels={props.channels}
          preferredChannelId={props.preferredChannelId}
          {...(example.success ? { initialKind: example.data } : {})}
          onCreated={props.onCreated}
          onDirtyChange={setBuilderDirty}
          onPendingChange={setCreating}
          isNavigationAllowed={transition.isNavigationAllowed}
        />
        <Chip
          variant="ghost"
          className="justify-self-start"
          disabled={creating}
          onClick={() => {
            transition.request(props.onBack);
          }}
        >
          Back
        </Chip>
        {transition.dialog}
      </div>
    </OnboardingStepFrame>
  );
}
