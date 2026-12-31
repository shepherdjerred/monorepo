import { useId } from "react";
import { PeopleRings, ArtFigure } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { trackOutboundClick } from "#src/lib/analytics.ts";
import { HERO_TITLE } from "#src/components/friendly-classes.ts";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";

/**
 * The install button goes through the backend route (same-tab, like the guild
 * picker): it mints the attribution `state` token, 302s to Discord, and
 * Discord returns the user to /app/installed, which forwards into
 * /welcome?guild=… — resuming this wizard past the install step.
 */
const INSTALL_URL = "/api/discord/install?surface=onboarding_wizard";

export function OnboardingInstallStep(props: {
  guildCount: number;
  isLoading: boolean;
  onRefresh: () => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const headingId = useId();
  const hasGuilds = props.guildCount > 0;
  const fact = hasGuilds
    ? `Scout is in ${props.guildCount.toString()} ${props.guildCount === 1 ? "server" : "servers"} you manage.`
    : props.isLoading
      ? "Checking your servers…"
      : "You need the Manage Server permission.";
  const add = (
    <a
      className={chipVariants({ variant: hasGuilds ? "default" : "go" })}
      href={INSTALL_URL}
      onClick={(clickEvent) => {
        trackOutboundClick(clickEvent, "bot_install_click", INSTALL_URL, {
          surface: "onboarding_wizard",
        });
      }}
    >
      Add Scout to Discord
    </a>
  );
  return (
    <OnboardingShell wide {...(hasGuilds ? { onSkip: props.onSkip } : {})}>
      <HeroPanel
        aria-labelledby={headingId}
        artSlot={
          <ArtFigure>
            <PeopleRings people={[]} />
          </ArtFigure>
        }
      >
        <div className="grid justify-items-start gap-3 py-6">
          <h1 id={headingId} className={HERO_TITLE}>
            Add Scout to your server
          </h1>
          <p
            role="status"
            className="m-0 font-display text-2xl leading-tight text-balance"
          >
            {fact}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {hasGuilds ? (
              <button
                type="button"
                className={chipVariants({ variant: "go" })}
                onClick={props.onContinue}
              >
                Continue
              </button>
            ) : null}
            {add}
            {hasGuilds ? null : (
              <button
                type="button"
                className={chipVariants({ variant: "ghost" })}
                onClick={props.onRefresh}
                disabled={props.isLoading}
              >
                Refresh
              </button>
            )}
          </div>
        </div>
      </HeroPanel>
    </OnboardingShell>
  );
}
