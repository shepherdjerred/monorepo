import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
} from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { match } from "ts-pattern";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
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
  type OnboardingEvent,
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

type ManageableGuild = RouterOutputs["guild"]["listManageable"][number];
type GuildChannel = RouterOutputs["guild"]["listChannels"][number];
type GuildSubscription = RouterOutputs["subscription"]["list"]["items"][number];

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

function NoServerSelected(props: { onBackToStart: () => void }) {
  return (
    <div className="mx-auto max-w-2xl space-y-3 py-8">
      <p className="text-sm text-scout-danger">No server selected.</p>
      <Button onClick={props.onBackToStart}>Back to start</Button>
    </div>
  );
}

function OnboardingWizardStepView(props: {
  state: OnboardingState;
  dispatch: Dispatch<OnboardingEvent>;
  guilds: ManageableGuild[];
  guildsLoading: boolean;
  channels: GuildChannel[];
  subs: GuildSubscription[];
  username: string;
  discordId: string;
  self: OnboardingSelfSubscription | null;
  onSelfAdded: (self: OnboardingSelfSubscription) => void;
  onRefreshGuilds: () => void;
  onInvalidateSubs: () => void;
  onSkip: () => void;
  onFinishCompleted: () => void;
  onFinishTo: (path: string) => void;
}): ReactElement {
  const { state, dispatch, guilds, channels, subs } = props;
  const guildId = state.selectedGuildId;

  function requireGuild(
    render: (gid: DiscordGuildId) => ReactElement,
  ): ReactElement {
    if (guildId === null) {
      return (
        <NoServerSelected
          onBackToStart={() => {
            dispatch({ type: "goto", step: "install" });
          }}
        />
      );
    }
    return render(guildId);
  }

  const advanceNext = () => {
    dispatch({ type: "next" });
  };
  const stepBack = () => {
    dispatch({ type: "back" });
  };

  return match(state.step)
    .with("install", () => (
      <OnboardingInstallStep
        guildCount={guilds.length}
        isLoading={props.guildsLoading}
        onRefresh={props.onRefreshGuilds}
        onContinue={() => {
          const first = guilds[0];
          if (first === undefined) return;
          dispatch(
            guilds.length === 1
              ? { type: "select-guild", guildId: first.id }
              : { type: "goto", step: "pick-guild" },
          );
        }}
        onSkip={props.onSkip}
      />
    ))
    .with("pick-guild", () => (
      <OnboardingPickGuildStep
        guilds={guilds}
        onSelect={(id) => {
          dispatch({ type: "select-guild", guildId: id });
        }}
        onBack={stepBack}
        onSkip={props.onSkip}
      />
    ))
    .with("choose-mode", () => (
      <OnboardingModeStep
        onSelectMode={(mode) => {
          dispatch({ type: "choose-mode", mode });
        }}
        onBack={stepBack}
        onSkip={props.onSkip}
      />
    ))
    .with("auto-graph", () =>
      requireGuild((gid) => (
        <OnboardingAutoGraphStep
          guildId={gid}
          channels={channels}
          discordId={props.discordId}
          existingSubs={subs.map((s) => ({
            alias: s.player.alias,
            accounts: s.player.accounts.map((a) => ({
              puuid: a.puuid,
              region: a.region,
            })),
          }))}
          onAdded={props.onInvalidateSubs}
          onContinue={advanceNext}
          onBack={stepBack}
          onSkip={props.onSkip}
        />
      )),
    )
    .with("concepts", () => (
      <OnboardingConceptsStep
        onNext={advanceNext}
        onBack={stepBack}
        onSkip={props.onSkip}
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
          username={isSelf ? props.username : ""}
          discordId={isSelf ? props.discordId : ""}
          existingSubs={
            isSelf
              ? []
              : subs.map((s) => ({
                  alias: s.player.alias,
                  channelId: s.channelId,
                }))
          }
          self={isSelf ? null : props.self}
          {...(isSelf ? { onSelfAdded: props.onSelfAdded } : {})}
          onAdded={props.onInvalidateSubs}
          onContinue={advanceNext}
          onBack={stepBack}
          onSkip={props.onSkip}
        />
      ));
    })
    .with("done", () => (
      <OnboardingDoneStep
        subCount={subs.length}
        onMore={() => {
          dispatch({ type: "goto", step: "choose-extra" });
        }}
        onFinish={props.onFinishCompleted}
        onBack={stepBack}
      />
    ))
    .with("choose-extra", () => (
      <OnboardingChooseExtraStep
        onChoose={(extra, exampleId) => {
          dispatch({ type: "choose", extra, exampleId });
        }}
        onBack={stepBack}
        onSkip={props.onSkip}
      />
    ))
    .with("build-report", () =>
      requireGuild((gid) => (
        <OnboardingReportStep
          guildId={gid}
          channels={channels}
          exampleId={state.selectedExampleId}
          onCreated={(reportId) => {
            props.onFinishTo(`/g/${gid}/reports/${reportId.toString()}`);
          }}
          onBack={stepBack}
          onSkip={props.onSkip}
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
            props.onFinishTo(
              `/g/${gid}/competitions/${competitionId.toString()}`,
            );
          }}
          onBack={stepBack}
          onSkip={props.onSkip}
        />
      )),
    )
    .exhaustive();
}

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

  // Alias and channel successfully tracked in subscribe-self. Anchors
  // teammate suggestions on the subscription the current user just added —
  // never on another guild member's row in the paginated list.
  const [self, setSelf] = useState<OnboardingSelfSubscription | null>(null);

  function complete(outcome: OnboardingOutcome): void {
    const user = meQuery.data?.user ?? null;
    if (user !== null) {
      markOnboardingComplete(user.discordId);
    }
    reportOnboardingOutcome(outcome);
  }

  function finish(outcome: OnboardingOutcome): void {
    complete(outcome);
    void navigate(guildId === null ? "/" : `/g/${guildId}/subscriptions`);
  }

  return (
    <OnboardingWizardStepView
      state={state}
      dispatch={dispatch}
      guilds={guildsQuery.data ?? []}
      guildsLoading={guildsQuery.isLoading}
      channels={channelsQuery.data ?? []}
      subs={subsQuery.data?.items ?? []}
      username={meQuery.data?.user?.username ?? ""}
      discordId={meQuery.data?.user?.discordId ?? ""}
      self={self}
      onSelfAdded={setSelf}
      onRefreshGuilds={() => {
        void queryClient.invalidateQueries({
          queryKey: trpc.guild.listManageable.pathKey(),
        });
      }}
      onInvalidateSubs={() => {
        void queryClient.invalidateQueries({
          queryKey: trpc.subscription.list.pathKey(),
        });
      }}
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
  );
}
