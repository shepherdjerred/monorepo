import { useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { ArtFigure, PeopleRings } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { HERO_TITLE } from "#src/components/friendly-classes.ts";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";
import { track } from "#src/lib/analytics.ts";
import {
  installCompletedEventProps,
  installContinueTarget,
  installLandingCopy,
  installLandingResult,
  type InstallLandingResult,
} from "#src/lib/onboarding/install-landing-state.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";
import { takeInstallTouch } from "#src/lib/install-touch.ts";

/**
 * Landing page Discord redirects to after the user adds the bot (the
 * registered `/app/installed` redirect URI). Discord echoes back the
 * single-use `state` token minted by /api/discord/install plus the chosen
 * `guild_id`; posting them to installAttribution.complete is what joins this
 * browser session to the new `GuildInstall` (marketing → install
 * attribution).
 *
 * Server-side token validation replaces the old sessionStorage nonce check: a
 * hand-crafted `/installed?guild_id=…` link has no valid unconsumed token, so
 * it gets the neutral "Finish setup" copy, never the install confirmation.
 * Copy, deep link, and the analytics event all come from the pure decisions
 * in `install-landing-state.ts` over the mutation's server-echoed response.
 */
export function InstallLanding() {
  const [params] = useSearchParams();
  const trpc = useTRPC();
  const headingId = useId();
  const session = useQuery(
    trpc.auth.sessionState.queryOptions(undefined, SESSION_QUERY_OPTIONS),
  );
  const completeMutation = useMutation(
    trpc.installAttribution.complete.mutationOptions(),
  );
  const completeRef = useRef(completeMutation.mutateAsync);
  completeRef.current = completeMutation.mutateAsync;
  const [mutationResult, setMutationResult] =
    useState<InstallLandingResult | null>(null);
  // Single-use consume: the token burns on first post, so React StrictMode's
  // double effect (or a re-render) must not fire the mutation twice.
  const firedRef = useRef(false);

  const state = params.get("state");
  const guildIdParam = DiscordGuildIdSchema.safeParse(params.get("guild_id"));
  const guildId = guildIdParam.success ? guildIdParam.data : undefined;
  const hasValidState = state !== null && state.length >= 32;
  const result: InstallLandingResult | null = hasValidState
    ? mutationResult
    : { outcome: "invalid", guildId: null };

  useEffect(() => {
    if (!hasValidState || firedRef.current) return;
    if (!session.isSuccess || session.data.user === null) return;
    const analyticsUserId = session.data.user.analyticsUserId;
    firedRef.current = true;
    void (async () => {
      try {
        const response = await completeRef.current({
          state,
          ...(guildId === undefined ? {} : { guildId }),
          touch: takeInstallTouch(analyticsUserId),
        });
        const eventProps = installCompletedEventProps(response);
        if (eventProps !== null) {
          track("bot_install_completed", eventProps);
        }
        setMutationResult(installLandingResult(response));
      } catch {
        // Attribution is best-effort; a failed post still leaves the user a
        // way forward into setup.
        setMutationResult({ outcome: "invalid", guildId: null });
      }
    })();
  }, [guildId, hasValidState, state, session.isSuccess, session.data]);

  // Session failures and signed-out responses are settled outcomes, not an
  // install still in progress. Keep the completion effect eligible to run if
  // the session later recovers; only the presentation falls back here.
  const sessionUnavailable =
    session.isError || (session.isSuccess && session.data.user === null);
  const displayResult =
    result ??
    (sessionUnavailable
      ? { outcome: "invalid" as const, guildId: null }
      : null);
  const copy = installLandingCopy(displayResult);
  const continueTo = installContinueTarget(displayResult);
  const server = displayResult?.guildId ?? null;

  return (
    <OnboardingShell wide>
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
            {copy.title}
          </h1>
          {copy.description === "" ? null : (
            <p
              role="status"
              className="m-0 font-display text-2xl leading-tight text-balance"
            >
              {copy.description}
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Link className={chipVariants({ variant: "go" })} to={continueTo}>
              Continue setup
            </Link>
            <Link
              className={chipVariants({ variant: "default" })}
              to={server === null ? "/" : `/g/${server}/subscriptions`}
            >
              {server === null ? "Go to Home" : "Go to your server"}
            </Link>
          </div>
        </div>
      </HeroPanel>
    </OnboardingShell>
  );
}
