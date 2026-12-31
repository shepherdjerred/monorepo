import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ALL_PERMISSIONS,
  type ExploreConversation,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { storyConversation } from "#src/lib/storybook/story-fixtures.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import { AppNavigation } from "./app-navigation.tsx";
import { UserMenu } from "./user-menu.tsx";

/**
 * The signed-in chrome: the left sidebar the whole workspace hangs off, and
 * the account dropdown anchored to the navbar's `@username`.
 */
const meta = {
  title: "Chrome/App Shell",
  component: AppNavigation,
  tags: ["autodocs"],
} satisfies Meta<typeof AppNavigation>;

export default meta;

type Story = StoryObj<typeof meta>;

const GUILD_ID = DiscordGuildIdSchema.parse("1337623164146155593");
const SECOND_GUILD_ID = DiscordGuildIdSchema.parse("1102222222222222222");

const CONVERSATIONS: ExploreConversation[] = [
  storyConversation(
    "11111111-1111-4111-8111-111111111111",
    "Ahri win rate by patch",
    12,
  ),
  storyConversation(
    "22222222-2222-4222-8222-222222222222",
    "Who has the most pentakills?",
    90,
  ),
  storyConversation(
    "33333333-3333-4333-8333-333333333333",
    "Jungle first-clear timings",
    3 * 24 * 60,
  ),
];

/** Everything the sidebar asks for, with every consumer tool switched on. */
const seedEverythingEnabled: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: GUILD_ID,
      name: "Summoner's Lounge",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: true,
      hallOfFameEnabled: true,
      permissions: [...ALL_PERMISSIONS],
    },
  ]);
  queryClient.setQueryData(trpc.explore.status.queryOptions().queryKey, {
    enabled: true,
    quota: [],
  });
  queryClient.setQueryData(
    trpc.consumerPlayer.status.queryOptions(undefined).queryKey,
    { state: "available", servers: "available", guildCount: 1 },
  );
  queryClient.setQueryData(trpc.consumerGuild.list.queryOptions().queryKey, [
    { id: GUILD_ID, name: "Summoner's Lounge", icon: null },
  ]);
  queryClient.setQueryData(trpc.challenge.status.queryOptions().queryKey, {
    enabled: true,
    servers: "available",
  });
  queryClient.setQueryData(trpc.clash.status.queryOptions().queryKey, {
    state: "available",
    guilds: [{ id: GUILD_ID, name: "Summoner's Lounge", icon: null }],
  });
  queryClient.setQueryData(trpc.dares.status.queryOptions().queryKey, {
    state: "available",
    guilds: [
      {
        id: GUILD_ID,
        name: "Summoner's Lounge",
        daresAvailable: true,
      },
    ],
  });
  queryClient.setQueryData(trpc.hall.status.queryOptions().queryKey, {
    state: "available",
    guilds: [{ id: GUILD_ID, name: "Summoner's Lounge", icon: null }],
  });
  queryClient.setQueryData(trpc.duel.status.queryOptions(undefined).queryKey, {
    state: "available",
    guilds: [{ id: GUILD_ID, name: "Summoner's Lounge", icon: null }],
  });
};

const seedOperator: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.operations.availability.queryOptions(undefined).queryKey,
    { temporal: "available" },
  );
};

/** A second server, shared and manageable. */
const seedTwoGuilds: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.consumerGuild.list.queryOptions().queryKey, [
    { id: GUILD_ID, name: "Summoner's Lounge", icon: null },
    { id: SECOND_GUILD_ID, name: "Baron Steal Society", icon: null },
  ]);
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: GUILD_ID,
      name: "Summoner's Lounge",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: true,
      hallOfFameEnabled: true,
      permissions: [...ALL_PERMISSIONS],
    },
    {
      id: SECOND_GUILD_ID,
      name: "Baron Steal Society",
      icon: null,
      isOwner: false,
      isDiscordAdmin: false,
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      permissions: [{ resource: "reports", action: "read" }],
    },
  ]);
};

const seedConversations: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.explore.list.queryOptions().queryKey, [
    ...CONVERSATIONS,
  ]);
};

/** Thirty servers, the first with a name far wider than the menu. */
const seedManyServers: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.consumerGuild.list.queryOptions().queryKey,
    Array.from({ length: 30 }, (_, index) => ({
      id: DiscordGuildIdSchema.parse(
        `11022222222222222${(index + 10).toString()}`,
      ),
      name:
        index === 0
          ? "A Very Long Server Name That Goes On Well Past The Menu's Edge"
          : `Community ${(index + 1).toString().padStart(2, "0")}`,
      icon: null,
    })),
  );
};

/** Someone who shares no server with Scout and manages none. */
const seedNoServers: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.guild.listManageable.queryOptions().queryKey,
    [],
  );
  queryClient.setQueryData(
    trpc.consumerPlayer.status.queryOptions(undefined).queryKey,
    { state: "no_shared_guild" },
  );
};

/** Every feature gate answered "off", as it is for the switched-off pages. */
const seedToolsDisabled: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.explore.status.queryOptions().queryKey, {
    enabled: false,
    quota: [],
  });
  queryClient.setQueryData(
    trpc.consumerPlayer.status.queryOptions(undefined).queryKey,
    { state: "feature_disabled" },
  );
  queryClient.setQueryData(trpc.challenge.status.queryOptions().queryKey, {
    enabled: false,
    servers: "available",
  });
  queryClient.setQueryData(trpc.clash.status.queryOptions().queryKey, {
    state: "feature_disabled",
    guilds: [],
  });
  queryClient.setQueryData(trpc.dares.status.queryOptions().queryKey, {
    state: "feature_disabled",
  });
  queryClient.setQueryData(trpc.hall.status.queryOptions().queryKey, {
    state: "feature_disabled",
    guilds: [],
  });
  queryClient.setQueryData(trpc.duel.status.queryOptions(undefined).queryKey, {
    state: "feature_disabled",
    guilds: [],
  });
};

export const NavigationInExplore: Story = {
  parameters: {
    routerEntries: ["/explore/11111111-1111-4111-8111-111111111111"],
    seedQueries: [seedEverythingEnabled, seedConversations],
  },
};

export const NavigationInGuildWorkspace: Story = {
  parameters: {
    routerEntries: [`/g/${GUILD_ID}/reports`],
    seedQueries: [seedEverythingEnabled, seedTwoGuilds],
  },
};

export const NavigationToolsDisabled: Story = {
  parameters: {
    routerEntries: [`/g/${GUILD_ID}/players`],
    seedQueries: [seedEverythingEnabled, seedToolsDisabled],
  },
};

export const NavigationNoServers: Story = {
  parameters: {
    routerEntries: ["/competitions"],
    seedQueries: [seedNoServers],
  },
};

export const NavigationManyServers: Story = {
  parameters: {
    routerEntries: ["/"],
    seedQueries: [seedEverythingEnabled, seedManyServers],
  },
};

/**
 * No seeds: the story transport never settles, so every availability query
 * stays pending and the sidebar renders the nothing-known-yet state.
 */
export const NavigationLoading: Story = {
  parameters: { routerEntries: ["/"] },
};

export const AccountMenu: Story = {
  render: () => (
    <div className="flex justify-end">
      <UserMenu username="faker" />
    </div>
  ),
};

export const OperatorAccountMenu: Story = {
  ...AccountMenu,
  parameters: { seedQueries: [seedOperator] },
};
