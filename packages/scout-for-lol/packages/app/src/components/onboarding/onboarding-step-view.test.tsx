import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { OnboardingWizardStepView } from "#src/components/onboarding/onboarding-step-view.tsx";
import {
  initialOnboardingState,
  type OnboardingState,
} from "#src/lib/onboarding/onboarding-steps.ts";

const GUILD_ID = DiscordGuildIdSchema.parse("377554990325301252");

const done = async (): Promise<void> => {
  // Inert step callbacks.
};
function noop(): void {
  // Inert step callbacks.
}

const ready = { status: "ready", retry: done } as const;

function renderStep(step: OnboardingState["step"]): string {
  return renderToStaticMarkup(
    <OnboardingWizardStepView
      state={{ ...initialOnboardingState, step, selectedGuildId: GUILD_ID }}
      dispatch={noop}
      guilds={[]}
      guildsRead={ready}
      channels={[]}
      channelsRead={ready}
      subs={[]}
      subsRead={{ status: "error", retry: done }}
      username="northstar"
      discordId="110000000000000001"
      linkedRiotId={undefined}
      self={null}
      onSelfAdded={noop}
      onRefreshGuilds={done}
      onInvalidateSubs={done}
      onSkip={noop}
      onFinishCompleted={noop}
      onFinishTo={noop}
    />,
  );
}

describe("a failed read of tracked players", () => {
  test.each(["choose-mode", "auto-graph", "subscribe-more", "done"] as const)(
    "is reported instead of showing none on %s",
    (step) => {
      expect(renderStep(step)).toContain("Couldn’t load your players");
    },
  );
});
