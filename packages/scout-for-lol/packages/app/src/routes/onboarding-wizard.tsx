import { useEffect, useReducer, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";
import {
  type OnboardingOutcome,
  type DiscordGuildId,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import {
  reportOnboardingOutcome,
  reportOnboardingStep,
} from "#src/lib/funnel.ts";
import {
  initialOnboardingState,
  onboardingReducer,
  toTelemetryStep,
  type OnboardingState,
} from "#src/lib/onboarding/onboarding-steps.ts";
import { markOnboardingComplete } from "#src/lib/onboarding/onboarding-storage.ts";
import type { OnboardingSelfSubscription } from "#src/components/onboarding/onboarding-subscribe-step.tsx";
import { useLinkGate } from "#src/components/onboarding/use-link-gate.tsx";
import { OnboardingWizardStepView } from "#src/components/onboarding/onboarding-step-view.tsx";
import { useSetupReads } from "#src/components/onboarding/use-setup-reads.ts";

function createInitialOnboardingState(
  guild: DiscordGuildId | null,
): OnboardingState {
  if (guild === null) return initialOnboardingState;
  return {
    step: "choose-mode",
    selectedGuildId: guild,
    selectedExampleId: null,
    // Deep-linked in from /installed — no pick-guild step was shown,
    // so back from choose-mode goes to install.
    conceptsBack: "install",
    doneBack: "auto-graph",
  };
}

export function OnboardingWizard() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Arriving from the post-install /installed page (?guild=…) skips the
  // install + pick-guild steps and lands on choose-mode (step 2).
  const [state, dispatch] = useReducer(
    onboardingReducer,
    DiscordGuildIdSchema.safeParse(searchParams.get("guild")).data ?? null,
    createInitialOnboardingState,
  );
  const guildId = state.selectedGuildId;
  // Whether the core flow was ever finished, for exit-outcome classification.
  const reachedDone = useRef(false);

  // Funnel: record each onboarding step as it is reached (fires on the initial
  // step and every transition). `step` is mapped to the bounded telemetry enum.
  useEffect(() => {
    if (state.step === "done") {
      reachedDone.current = true;
    }
    reportOnboardingStep(toTelemetryStep(state.step));
  }, [state.step]);

  const meQuery = useQuery(
    trpc.auth.sessionState.queryOptions(undefined, SESSION_QUERY_OPTIONS),
  );
  const reads = useSetupReads(guildId);

  // Alias and channel successfully tracked in subscribe-self. Anchors
  // teammate suggestions on the subscription the current user just added —
  // never on another guild member's row in the paginated list.
  const [self, setSelf] = useState<OnboardingSelfSubscription | null>(null);

  function complete(outcome: OnboardingOutcome): void {
    const user = meQuery.data?.user ?? null;
    if (user !== null) {
      markOnboardingComplete(user.id);
    }
    reportOnboardingOutcome(outcome);
  }

  function finish(outcome: OnboardingOutcome): void {
    complete(outcome);
    void navigate(guildId === null ? "/" : `/g/${guildId}/subscriptions`);
  }

  const link = useLinkGate({
    atEntry: state.step === "install" || state.step === "choose-mode",
    guildId,
    username: meQuery.data?.user?.username ?? "",
    riotResult: searchParams.get("riot"),
  });
  if (link.gate !== null) return link.gate;

  return (
    <>
      {link.notice}
      <OnboardingWizardStepView
        state={state}
        dispatch={dispatch}
        {...reads}
        username={meQuery.data?.user?.username ?? ""}
        discordId={meQuery.data?.user?.discordId ?? ""}
        linkedRiotId={link.linkedRiotId}
        self={self}
        onSelfAdded={setSelf}
        onSkip={() => {
          finish(reachedDone.current ? "completed" : "skipped");
        }}
        onFinishCompleted={() => {
          finish("completed");
        }}
        onFinishTo={(path) => {
          complete("completed");
          void navigate(path);
        }}
      />
    </>
  );
}
