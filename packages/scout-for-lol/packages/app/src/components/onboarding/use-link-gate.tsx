import { useState, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  isLinkStepSkipped,
  skipLinkStep,
} from "#src/lib/onboarding/link-return.ts";
import { riotLinkMessage } from "#src/lib/riot-link.ts";
import { OnboardingLinkStep } from "#src/components/onboarding/onboarding-link-step.tsx";
import { OnboardingLoading } from "#src/components/onboarding/onboarding-states.tsx";

/**
 * Linking comes first in setup, for someone with no linked account yet. It
 * never holds setup up: it can be skipped, and if accounts can't be read the
 * optional step is left out.
 */
export function useLinkGate(params: {
  /** On a step the link step may stand in front of. */
  atEntry: boolean;
  guildId: DiscordGuildId | null;
  username: string;
  /** How a link started here ended, from the address. */
  riotResult: string | null;
}): {
  gate: ReactElement | null;
  notice: ReactNode;
  linkedRiotId: string | undefined;
} {
  const trpc = useTRPC();
  const accounts = useQuery(trpc.riotAccount.list.queryOptions());
  const [skipped, setSkipped] = useState(() =>
    isLinkStepSkipped(globalThis.window.sessionStorage),
  );
  const riot = accounts.data;
  const first = riot?.accounts[0];
  const linkedRiotId =
    first === undefined ? undefined : `${first.gameName}#${first.tagLine}`;
  const notice =
    params.atEntry && params.riotResult === "linked" ? (
      <p role="status" className="m-0 px-4 pt-4 text-center font-semibold">
        Account linked.
      </p>
    ) : null;
  const open = params.atEntry && !skipped;

  if (open && accounts.isPending) {
    return { gate: <OnboardingLoading />, notice, linkedRiotId };
  }
  const canLink =
    riot !== undefined &&
    riot.linkingEnabled &&
    riot.linkingConfigured &&
    riot.accounts.length === 0;
  const gate =
    open && canLink ? (
      <OnboardingLinkStep
        username={params.username}
        guildId={params.guildId}
        error={riotLinkMessage(params.riotResult)}
        onLater={() => {
          skipLinkStep(globalThis.window.sessionStorage);
          setSkipped(true);
        }}
      />
    ) : null;
  return { gate, notice, linkedRiotId };
}
