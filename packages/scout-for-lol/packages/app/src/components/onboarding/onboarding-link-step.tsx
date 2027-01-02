import { useId } from "react";
import { Link } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { SkyOverLand } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";
import { HERO_TITLE, TEXT_LINK } from "#src/components/friendly-classes.ts";
import {
  rememberSetupReturn,
  forgetSetupReturn,
} from "#src/lib/onboarding/link-return.ts";
import { riotLinkStartMessage, startRiotLink } from "#src/lib/riot-link.ts";

/** The first step of setup for someone with no linked League account. */
export function OnboardingLinkStep(props: {
  username: string;
  /** The server already being set up, so linking comes back to it. */
  guildId: DiscordGuildId | null;
  /** Why the last try did not link. */
  error: string | null;
  onLater: () => void;
}) {
  const headingId = useId();
  const link = useMutation({
    // Starting OAuth allocates a one-time flow, so every attempt is a click.
    mutationFn: async () => {
      rememberSetupReturn(
        globalThis.window.sessionStorage,
        props.guildId,
        Date.now(),
      );
      await startRiotLink();
    },
    retry: false,
    networkMode: "always",
    onError: () => {
      forgetSetupReturn(globalThis.window.sessionStorage);
    },
  });
  const error = link.isError ? riotLinkStartMessage(link.error) : props.error;
  return (
    <OnboardingShell wide>
      <HeroPanel aria-labelledby={headingId} artSlot={<SkyOverLand />}>
        <div className="grid justify-items-start gap-3 py-6">
          <h1 id={headingId} className={`${HERO_TITLE} max-w-[13ch]`}>
            Which account is yours?
          </h1>
          <p className="m-0 font-display text-3xl leading-tight [overflow-wrap:anywhere]">
            Hi, @{props.username}.
          </p>
          {error === null ? null : (
            <p role="alert" className="m-0 font-semibold text-scout-danger">
              {error}{" "}
              <Link className={TEXT_LINK} to="/feedback">
                Contact support
              </Link>
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={chipVariants({ variant: "go" })}
              disabled={link.isPending}
              onClick={() => {
                link.mutate();
              }}
            >
              {link.isPending ? "Connecting…" : "Link Riot account"}
            </button>
            <button
              type="button"
              className={chipVariants({ variant: "ghost" })}
              onClick={props.onLater}
            >
              Later
            </button>
          </div>
        </div>
      </HeroPanel>
    </OnboardingShell>
  );
}
