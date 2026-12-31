import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  P,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  DiscordChannelIdSchema,
} from "@scout-for-lol/data";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import { OnboardingConceptsStep } from "./onboarding-concepts-step.tsx";
import { OnboardingCompetitionStep } from "./onboarding-competition-step.tsx";
import { OnboardingDoneStep } from "./onboarding-done-step.tsx";
import { OnboardingChooseExtraStep } from "./onboarding-extras-choice-step.tsx";
import { OnboardingLinkStep } from "./onboarding-link-step.tsx";
import { OnboardingInstallStep } from "./onboarding-install-step.tsx";
import { OnboardingPickGuildStep } from "./onboarding-pick-guild-step.tsx";
import { OnboardingReportStep } from "./onboarding-report-step.tsx";
import { OnboardingSubscribeStep } from "./onboarding-subscribe-step.tsx";

const GUILD_ID = DiscordGuildIdSchema.parse("377554990325301252");

const REPORTS_CHANNEL = DiscordChannelIdSchema.parse("1102938475610293847");
const RANKED_CHANNEL = DiscordChannelIdSchema.parse("1102938475610293848");

const CHANNELS = [
  { id: REPORTS_CHANNEL, name: "match-reports" },
  { id: RANKED_CHANNEL, name: "ranked-grind" },
  { id: DiscordChannelIdSchema.parse("1102938475610293849"), name: "general" },
];

const GUILDS = [
  {
    id: GUILD_ID,
    name: "Baron Steal Enjoyers",
    icon: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    isOwner: true,
  },
  {
    id: DiscordGuildIdSchema.parse("377554990325301253"),
    name: "Howling Abyss Regulars",
    icon: null,
    isOwner: false,
  },
];

const SELF_SUBSCRIPTION = { alias: "RiverQuartz", channelId: REPORTS_CHANNEL };

const EXISTING_SUBS = [
  { alias: "RiverQuartz", channelId: REPORTS_CHANNEL },
  { alias: "TidalWren", channelId: REPORTS_CHANNEL },
  { alias: "Marrow", channelId: RANKED_CHANNEL },
];

function noop(): void {
  // Story callbacks are deliberately inert.
}

/**
 * The competition builder waits on `usePermissions`, which reads the cached
 * `guild.listManageable` entry, so a story that never seeds it renders
 * "Loading builder…" forever.
 */
const seedCompetitionPermissions: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: GUILD_ID,
      name: "Baron Steal Enjoyers",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      permissions: [
        P("competitions", "create"),
        P("competitions", "invite"),
        P("competitions", "schedule"),
      ],
    },
  ]);
};

const meta = {
  title: "Onboarding/Steps",
  component: OnboardingConceptsStep,
  tags: ["autodocs"],
} satisfies Meta<typeof OnboardingConceptsStep>;

export default meta;

type Story = StoryObj<typeof meta>;

const stepArgs = { onNext: noop, onBack: noop, onSkip: noop };

export const ConceptsStep: Story = { args: stepArgs };

export const InstallStepFirstRun: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingInstallStep
      guildCount={0}
      isLoading={false}
      onRefresh={noop}
      onContinue={noop}
      onSkip={noop}
    />
  ),
};

export const InstallStepWithGuilds: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingInstallStep
      guildCount={2}
      isLoading={false}
      onRefresh={noop}
      onContinue={noop}
      onSkip={noop}
    />
  ),
};

export const PickGuildStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingPickGuildStep
      guilds={GUILDS}
      onSelect={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

export const SubscribeSelfStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingSubscribeStep
      mode="self"
      guildId={GUILD_ID}
      channels={CHANNELS}
      username="RiverQuartz"
      discordId="444"
      existingSubs={[]}
      self={null}
      onAdded={noop}
      onContinue={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

export const SubscribeMoreStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingSubscribeStep
      mode="more"
      guildId={GUILD_ID}
      channels={CHANNELS}
      username="RiverQuartz"
      discordId="444"
      existingSubs={EXISTING_SUBS}
      self={SELF_SUBSCRIPTION}
      onAdded={noop}
      onContinue={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

/** Self step skipped: no suggestion anchor, so only the manual form shows. */
export const SubscribeMoreAfterSkippedSelf: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingSubscribeStep
      mode="more"
      guildId={GUILD_ID}
      channels={CHANNELS}
      username=""
      discordId=""
      existingSubs={[]}
      self={null}
      onAdded={noop}
      onContinue={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

/** Loaded teammate suggestions: the query key must match the component input. */
const seedTeammates: StorySeed = (trpc, queryClient) => {
  const seed: RouterOutputs["player"]["suggestTeammates"] = {
    kind: "ok",
    suggestions: [
      {
        puuid: LeaguePuuidSchema.parse(
          "duo-puuid000000000000000000000000000000000000000000000000000000000000000000000",
        ),
        gameName: "DuoQueue",
        tagLine: "NA1",
        riotId: "DuoQueue#NA1",
        region: "AMERICA_NORTH",
        gamesTogether: 7,
        lastPlayedMs: 1_771_000_000_000,
      },
      {
        puuid: LeaguePuuidSchema.parse(
          "flex-puuid00000000000000000000000000000000000000000000000000000000000000000000",
        ),
        gameName: "FlexFriend",
        tagLine: "EUW",
        riotId: "FlexFriend#EUW",
        region: "EU_WEST",
        gamesTogether: 3,
        lastPlayedMs: 1_770_500_000_000,
      },
    ],
  };
  queryClient.setQueryData(
    trpc.player.suggestTeammates.queryOptions({
      guildId: GUILD_ID,
      alias: "RiverQuartz",
    }).queryKey,
    seed,
  );
};

export const SubscribeMoreWithSuggestions: Story = {
  args: stepArgs,
  parameters: { seedQueries: [seedTeammates] },
  render: () => (
    <OnboardingSubscribeStep
      mode="more"
      guildId={GUILD_ID}
      channels={CHANNELS}
      username="RiverQuartz"
      discordId="444"
      existingSubs={EXISTING_SUBS}
      self={SELF_SUBSCRIPTION}
      onAdded={noop}
      onContinue={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

export const DoneStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingDoneStep
      guildId={GUILD_ID}
      discordId="444"
      players={[
        { channelId: REPORTS_CHANNEL, player: { id: 1, discordId: "444" } },
        { channelId: REPORTS_CHANNEL, player: { id: 2, discordId: null } },
        { channelId: REPORTS_CHANNEL, player: { id: 3, discordId: null } },
      ]}
      channels={CHANNELS}
      onAddPlayers={noop}
      onPick={noop}
      onFinish={noop}
      onBack={noop}
    />
  ),
};

export const DoneStepWithoutPlayers: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingDoneStep
      guildId={GUILD_ID}
      discordId="444"
      players={[]}
      channels={CHANNELS}
      onAddPlayers={noop}
      onPick={noop}
      onFinish={noop}
      onBack={noop}
    />
  ),
};

export const LinkStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingLinkStep
      username="northstar"
      guildId={null}
      error={null}
      onLater={noop}
    />
  ),
};

export const ExtrasChoiceStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingChooseExtraStep onChoose={noop} onBack={noop} onSkip={noop} />
  ),
};

export const ReportStep: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingReportStep
      guildId={GUILD_ID}
      channels={CHANNELS}
      exampleId="games"
      onCreated={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

export const CompetitionStep: Story = {
  args: stepArgs,
  parameters: { seedQueries: [seedCompetitionPermissions] },
  render: () => (
    <OnboardingCompetitionStep
      guildId={GUILD_ID}
      channels={CHANNELS}
      exampleId="games-sprint"
      onCreated={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};

export const CompetitionStepLoading: Story = {
  args: stepArgs,
  render: () => (
    <OnboardingCompetitionStep
      guildId={GUILD_ID}
      channels={CHANNELS}
      exampleId="games-sprint"
      onCreated={noop}
      onBack={noop}
      onSkip={noop}
    />
  ),
};
