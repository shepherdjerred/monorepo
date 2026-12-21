import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { match } from "ts-pattern";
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
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  initialOnboardingState,
  onboardingReducer,
  toTelemetryStep,
  type OnboardingState,
} from "#src/lib/onboarding/onboarding-steps.ts";
import { markOnboardingComplete } from "#src/lib/onboarding/onboarding-storage.ts";
import { OnboardingInstallStep } from "#src/components/onboarding/onboarding-install-step.tsx";
import { OnboardingPickGuildStep } from "#src/components/onboarding/onboarding-pick-guild-step.tsx";
import { OnboardingConceptsStep } from "#src/components/onboarding/onboarding-concepts-step.tsx";
import { OnboardingModeStep } from "#src/components/onboarding/onboarding-mode-step.tsx";
import { OnboardingAutoGraphStep } from "#src/components/onboarding/onboarding-auto-graph-step.tsx";
import {
  OnboardingSubscribeStep,
  type OnboardingSelfSubscription,
} from "#src/components/onboarding/onboarding-subscribe-step.tsx";
import { OnboardingDoneStep } from "#src/components/onboarding/onboarding-done-step.tsx";
import { OnboardingChooseExtraStep } from "#src/components/onboarding/onboarding-extras-choice-step.tsx";
import { OnboardingReportStep } from "#src/components/onboarding/onboarding-report-step.tsx";
import { OnboardingCompetitionStep } from "#src/components/onboarding/onboarding-competition-step.tsx";

export function OnboardingWizard() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Arriving from the post-install /installed page (?guild=…) skips the
  // install + pick-guild steps and lands on choose-mode (step 2).
  const [state, dispatch] = useReducer(
    onboardingReducer,
    DiscordGuildIdSchema.safeParse(searchParams.get("guild")).data ?? null,
    (guild): OnboardingState =>
      guild === null
        ? initialOnboardingState
        : {
            step: "choose-mode",
            selectedGuildId: guild,
            selectedExampleId: null,
            // Deep-linked in from /installed — no pick-guild step was shown,
            // so back from choose-mode goes to install.
            conceptsBack: "install",
            doneBack: "auto-graph",
          },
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
  const guildsQuery = useQuery(trpc.guild.listManageable.queryOptions());
  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: guildId ?? "" },
      { enabled: guildId !== null },
    ),
  );
  const subsQuery = useQuery(
    trpc.subscription.list.queryOptions(
      { guildId: guildId ?? "" },
      { enabled: guildId !== null },
    ),
  );

  const guilds = guildsQuery.data ?? [];
  const channels = channelsQuery.data ?? [];
  // subscription.list is paginated ({ items, nextCursor }); the onboarding
  // wizard only needs the first page's items for its "tracking so far" list.
  const subs = subsQuery.data?.items ?? [];
  // Alias and channel successfully tracked in subscribe-self. Anchors
  // teammate suggestions on the subscription the current user just added —
  // never on another guild member's row in the paginated list. Null until the
  // self step adds a subscription; skipping it leaves no suggestion anchor.
  const [self, setSelf] = useState<OnboardingSelfSubscription | null>(null);

  function complete(outcome: OnboardingOutcome): void {
    const user = meQuery.data?.user ?? null;
    if (user !== null) {
      markOnboardingComplete(user.discordId);
    }
    reportOnboardingOutcome(outcome);
  }

  // Leaving from "Skip setup" only counts as abandonment if the user never got
  // as far as the done step. The steps after `done` (report/competition) are
  // optional extras, so skipping those is a finished setup, not a dropout.
  function outcomeForExit(): OnboardingOutcome {
    return reachedDone.current ? "completed" : "skipped";
  }

  function finish(outcome: OnboardingOutcome): void {
    complete(outcome);
    void navigate(guildId === null ? "/" : `/g/${guildId}/subscriptions`);
  }
  function finishTo(path: string): void {
    complete("completed");
    void navigate(path);
  }
  function skip(): void {
    finish(outcomeForExit());
  }
  function finishCompleted(): void {
    finish("completed");
  }

  function invalidateSubscriptions(): void {
    void queryClient.invalidateQueries({
      queryKey: trpc.subscription.list.pathKey(),
    });
  }
  function advanceNext(): void {
    dispatch({ type: "next" });
  }
  function stepBack(): void {
    dispatch({ type: "back" });
  }

  function requireGuild(
    render: (gid: DiscordGuildId) => ReactElement,
  ): ReactElement {
    if (guildId === null) {
      return (
        <div className="mx-auto max-w-2xl space-y-3 py-8">
          <p className="text-sm text-scout-danger">No server selected.</p>
          <Button
            onClick={() => {
              dispatch({ type: "goto", step: "install" });
            }}
          >
            Back to start
          </Button>
        </div>
      );
    }
    return render(guildId);
  }

  return match(state.step)
    .with("install", () => (
      <OnboardingInstallStep
        guildCount={guilds.length}
        isLoading={guildsQuery.isLoading}
        onRefresh={() => {
          void queryClient.invalidateQueries({
            queryKey: trpc.guild.listManageable.pathKey(),
          });
        }}
        onContinue={() => {
          const first = guilds[0];
          if (first === undefined) return;
          dispatch(
            guilds.length === 1
              ? { type: "select-guild", guildId: first.id }
              : { type: "goto", step: "pick-guild" },
          );
        }}
        onSkip={skip}
      />
    ))
    .with("pick-guild", () => (
      <OnboardingPickGuildStep
        guilds={guilds}
        onSelect={(id) => {
          dispatch({ type: "select-guild", guildId: id });
        }}
        onBack={() => {
          dispatch({ type: "back" });
        }}
        onSkip={skip}
      />
    ))
    .with("choose-mode", () => (
      <OnboardingModeStep
        onSelectMode={(mode) => {
          dispatch({ type: "choose-mode", mode });
        }}
        onBack={() => {
          dispatch({ type: "back" });
        }}
        onSkip={skip}
      />
    ))
    .with("auto-graph", () =>
      requireGuild((gid) => (
        <OnboardingAutoGraphStep
          guildId={gid}
          channels={channels}
          discordId={meQuery.data?.user?.discordId ?? ""}
          existingSubs={subs.map((s) => ({
            alias: s.player.alias,
            accounts: s.player.accounts.map((a) => ({
              puuid: a.puuid,
              region: a.region,
            })),
          }))}
          onAdded={invalidateSubscriptions}
          onContinue={advanceNext}
          onBack={stepBack}
          onSkip={skip}
        />
      )),
    )
    .with("concepts", () => (
      <OnboardingConceptsStep
        onNext={() => {
          dispatch({ type: "next" });
        }}
        onBack={() => {
          dispatch({ type: "back" });
        }}
        onSkip={skip}
      />
    ))
    .with("subscribe-self", "subscribe-more", (step) => {
      const isSelf = step === "subscribe-self";
      return requireGuild((gid) => (
        <OnboardingSubscribeStep
          key={state.step}
          mode={isSelf ? "self" : "more"}
          guildId={gid}
          channels={channels}
          username={isSelf ? (meQuery.data?.user?.username ?? "") : ""}
          discordId={isSelf ? (meQuery.data?.user?.discordId ?? "") : ""}
          existingSubs={
            isSelf
              ? []
              : subs.map((s) => ({
                  alias: s.player.alias,
                  channelId: s.channelId,
                }))
          }
          self={isSelf ? null : self}
          {...(isSelf ? { onSelfAdded: setSelf } : {})}
          onAdded={invalidateSubscriptions}
          onContinue={advanceNext}
          onBack={stepBack}
          onSkip={skip}
        />
      ));
    })
    .with("done", () => (
      <OnboardingDoneStep
        subCount={subs.length}
        onMore={() => {
          dispatch({ type: "goto", step: "choose-extra" });
        }}
        onFinish={finishCompleted}
        onBack={() => {
          dispatch({ type: "back" });
        }}
      />
    ))
    .with("choose-extra", () => (
      <OnboardingChooseExtraStep
        onChoose={(extra, exampleId) => {
          dispatch({ type: "choose", extra, exampleId });
        }}
        onBack={() => {
          dispatch({ type: "back" });
        }}
        onSkip={skip}
      />
    ))
    .with("build-report", () =>
      requireGuild((gid) => (
        <OnboardingReportStep
          guildId={gid}
          channels={channels}
          exampleId={state.selectedExampleId}
          onCreated={(reportId) => {
            finishTo(`/g/${gid}/reports/${reportId.toString()}`);
          }}
          onBack={() => {
            dispatch({ type: "back" });
          }}
          onSkip={skip}
        />
      )),
    )
    .with("build-competition", () =>
      requireGuild((gid) => (
        <OnboardingCompetitionStep
          guildId={gid}
          channels={channels}
          exampleId={state.selectedExampleId}
          onCreated={(competitionId) => {
            finishTo(`/g/${gid}/competitions/${competitionId.toString()}`);
          }}
          onBack={() => {
            dispatch({ type: "back" });
          }}
          onSkip={skip}
        />
      )),
    )
    .exhaustive();
}
