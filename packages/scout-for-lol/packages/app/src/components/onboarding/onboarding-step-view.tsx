import type { Dispatch, ReactElement } from "react";
import { match } from "ts-pattern";
import type { DiscordGuildId } from "@scout-for-lol/data";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import { reportOnboardingStep } from "#src/lib/funnel.ts";
import type {
  OnboardingEvent,
  OnboardingState,
} from "#src/lib/onboarding/onboarding-steps.ts";
import { OnboardingInstallStep } from "#src/components/onboarding/onboarding-install-step.tsx";
import { OnboardingPickGuildStep } from "#src/components/onboarding/onboarding-pick-guild-step.tsx";
import { OnboardingConceptsStep } from "#src/components/onboarding/onboarding-concepts-step.tsx";
import { OnboardingAutoGraphStep } from "#src/components/onboarding/onboarding-auto-graph-step.tsx";
import {
  OnboardingSubscribeStep,
  type OnboardingSelfSubscription,
} from "#src/components/onboarding/onboarding-subscribe-step.tsx";
import { OnboardingDoneStep } from "#src/components/onboarding/onboarding-done-step.tsx";
import { OnboardingChooseExtraStep } from "#src/components/onboarding/onboarding-extras-choice-step.tsx";
import { OnboardingReportStep } from "#src/components/onboarding/onboarding-report-step.tsx";
import { OnboardingCompetitionStep } from "#src/components/onboarding/onboarding-competition-step.tsx";
import {
  OnboardingLoading,
  OnboardingNoServer,
  OnboardingUnavailable,
} from "#src/components/onboarding/onboarding-states.tsx";

export type ManageableGuild = RouterOutputs["guild"]["listManageable"][number];
export type GuildChannel = RouterOutputs["guild"]["listChannels"][number];
export type GuildSubscription =
  RouterOutputs["subscription"]["list"]["items"][number];

/** A read the current step depends on. A failed one must not look empty. */
export type SetupRead = {
  status: "pending" | "error" | "ready";
  retry: () => Promise<void>;
};

type StepViewProps = {
  state: OnboardingState;
  dispatch: Dispatch<OnboardingEvent>;
  guilds: ManageableGuild[];
  guildsRead: SetupRead;
  channels: GuildChannel[];
  channelsRead: SetupRead;
  subs: GuildSubscription[];
  subsRead: SetupRead;
  username: string;
  discordId: string;
  linkedRiotId: string | undefined;
  self: OnboardingSelfSubscription | null;
  onSelfAdded: (self: OnboardingSelfSubscription) => void;
  onRefreshGuilds: () => Promise<void>;
  onInvalidateSubs: () => Promise<void>;
  onSkip: () => void;
  onFinishCompleted: () => void;
  onFinishTo: (path: string) => void;
};

function awaiting(
  read: SetupRead,
  title: string,
  onSkip: () => void,
  render: () => ReactElement,
): ReactElement {
  if (read.status === "pending") return <OnboardingLoading />;
  if (read.status === "error") {
    return (
      <OnboardingUnavailable
        title={title}
        onRetry={() => void read.retry()}
        onSkip={onSkip}
      />
    );
  }
  return render();
}

/** The steps that act on a server, once it and its channels are known. */
function withServer(
  props: StepViewProps,
  render: (guildId: DiscordGuildId) => ReactElement,
): ReactElement {
  const guildId = props.state.selectedGuildId;
  if (guildId === null) {
    return (
      <OnboardingNoServer
        onBackToStart={() => {
          props.dispatch({ type: "goto", step: "install" });
        }}
      />
    );
  }
  return awaiting(
    props.channelsRead,
    "Couldn’t load your channels",
    props.onSkip,
    () => render(guildId),
  );
}

/**
 * Steps that leave out people already tracked need that list first: without it
 * they would suggest, or show, the wrong people.
 */
function withPlayers(
  props: StepViewProps,
  render: () => ReactElement,
): ReactElement {
  return awaiting(
    props.subsRead,
    "Couldn’t load your players",
    props.onSkip,
    render,
  );
}

function findPeopleStep(props: StepViewProps, guildId: DiscordGuildId) {
  const { state, dispatch } = props;
  const name = props.guilds.find((guild) => guild.id === guildId)?.name;
  const changeServer = () => {
    dispatch({ type: "goto", step: state.conceptsBack });
  };
  return (
    <OnboardingAutoGraphStep
      guildId={guildId}
      channels={props.channels}
      discordId={props.discordId}
      initialRiotId={props.linkedRiotId}
      server={name === undefined ? undefined : { name, onChange: changeServer }}
      existingSubs={props.subs.map((s) => ({
        alias: s.player.alias,
        accounts: s.player.accounts.map((a) => ({
          puuid: a.puuid,
          region: a.region,
        })),
      }))}
      onAdded={() => void props.onInvalidateSubs()}
      onFind={() => {
        if (state.step === "choose-mode") {
          dispatch({ type: "choose-mode", mode: "auto" });
        }
      }}
      onAddMyself={() => {
        dispatch({ type: "choose-mode", mode: "manual" });
      }}
      onContinue={() => {
        dispatch({ type: "next" });
      }}
      onBack={changeServer}
      onSkip={props.onSkip}
    />
  );
}

function playerStep(
  props: StepViewProps,
  mode: "self" | "more",
  guildId: DiscordGuildId,
) {
  const isSelf = mode === "self";
  return (
    <OnboardingSubscribeStep
      key={mode}
      mode={mode}
      guildId={guildId}
      channels={props.channels}
      username={isSelf ? props.username : ""}
      discordId={isSelf ? props.discordId : ""}
      existingSubs={
        isSelf
          ? []
          : props.subs.map((s) => ({
              alias: s.player.alias,
              channelId: s.channelId,
            }))
      }
      self={isSelf ? null : props.self}
      {...(isSelf ? { onSelfAdded: props.onSelfAdded } : {})}
      onAdded={() => void props.onInvalidateSubs()}
      onContinue={() => {
        props.dispatch({ type: "next" });
      }}
      onBack={() => {
        props.dispatch({ type: "back" });
      }}
      onSkip={props.onSkip}
    />
  );
}

function doneStep(props: StepViewProps, guildId: DiscordGuildId) {
  return withPlayers(props, () => (
    <OnboardingDoneStep
      guildId={guildId}
      discordId={props.discordId}
      players={props.subs}
      channels={props.channels}
      onAddPlayers={() => {
        props.dispatch({ type: "goto", step: "subscribe-self" });
      }}
      onPick={(extra, exampleId) => {
        // These rows are the report-or-competition choice, made here.
        reportOnboardingStep("choose-extra");
        props.dispatch({ type: "choose", extra, exampleId });
      }}
      onFinish={props.onFinishCompleted}
      onBack={() => {
        props.dispatch({ type: "back" });
      }}
    />
  ));
}

export function OnboardingWizardStepView(props: StepViewProps): ReactElement {
  const { state, dispatch, guilds, channels } = props;
  const stepBack = () => {
    dispatch({ type: "back" });
  };

  return match(state.step)
    .with("install", () =>
      awaiting(
        {
          // The install button stays up while the list loads.
          status: props.guildsRead.status === "error" ? "error" : "ready",
          retry: props.guildsRead.retry,
        },
        "Couldn’t load your servers",
        props.onSkip,
        () => (
          <OnboardingInstallStep
            guildCount={guilds.length}
            isLoading={props.guildsRead.status === "pending"}
            onRefresh={() => void props.onRefreshGuilds()}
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
        ),
      ),
    )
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
    .with("choose-mode", "auto-graph", () =>
      // One view for both, so what was typed survives starting the scan.
      withServer(props, (guildId) =>
        withPlayers(props, () => findPeopleStep(props, guildId)),
      ),
    )
    .with("concepts", () => (
      <OnboardingConceptsStep
        onNext={() => {
          dispatch({ type: "next" });
        }}
        onBack={stepBack}
        onSkip={props.onSkip}
      />
    ))
    .with("subscribe-self", () =>
      withServer(props, (guildId) => playerStep(props, "self", guildId)),
    )
    .with("subscribe-more", () =>
      withServer(props, (guildId) =>
        withPlayers(props, () => playerStep(props, "more", guildId)),
      ),
    )
    .with("done", () =>
      withServer(props, (guildId) => doneStep(props, guildId)),
    )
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
      withServer(props, (guildId) => (
        <OnboardingReportStep
          guildId={guildId}
          channels={channels}
          exampleId={state.selectedExampleId}
          onCreated={(reportId) => {
            props.onFinishTo(`/g/${guildId}/reports/${reportId.toString()}`);
          }}
          onBack={stepBack}
          onSkip={props.onSkip}
        />
      )),
    )
    .with("build-competition", () =>
      withServer(props, (guildId) => (
        <OnboardingCompetitionStep
          guildId={guildId}
          channels={channels}
          preferredChannelId={props.self?.channelId}
          exampleId={state.selectedExampleId}
          onCreated={(competitionId) => {
            props.onFinishTo(
              `/g/${guildId}/competitions/${competitionId.toString()}`,
            );
          }}
          onBack={stepBack}
          onSkip={props.onSkip}
        />
      )),
    )
    .exhaustive();
}
