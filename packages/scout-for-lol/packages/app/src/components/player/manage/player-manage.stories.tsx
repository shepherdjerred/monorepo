import {
  CompetitionIdSchema,
  createPermissionSet,
  DiscordAccountIdSchema,
  LeaguePuuidSchema,
  P,
  ALL_PERMISSIONS,
} from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { PlayerManageView } from "#src/components/player/manage/player-manage-view.tsx";
import type {
  ManagedPlayer,
  PlayerWrites,
} from "#src/components/player/manage/player-types.ts";
import {
  MANAGE_GUILD_ID,
  MATCH_REPORTS,
  manageWorld,
  RANKED_ONLY,
} from "#src/lib/storybook/manage-server-seeds.ts";

const VIEWER = DiscordAccountIdSchema.parse("100000000000000007");
const LONG = "Maximilian Featherstonehaugh III";
const DAY_MS = 86_400_000;

function ignore() {
  return;
}

const writes: PlayerWrites = {
  unlinkPending: false,
  deleteAccountPending: false,
  deletePlayerPending: false,
  unlink: ignore,
  deleteAccount: ignore,
  deletePlayer: ignore,
};

const linked = {
  id: VIEWER,
  username: "oakheart",
  displayName: "Oakheart",
  avatar: null,
};

function account(id: number, name: string | null, daysAgo: number | null) {
  return {
    id,
    alias: name ?? "account",
    puuid: LeaguePuuidSchema.parse("a".repeat(77) + id.toString()),
    region: "AMERICA_NORTH",
    riotGameName: name,
    riotTagLine: name === null ? null : "NA1",
    riotIdUpdatedAt: null,
    lastMatchTime:
      daysAgo === null
        ? null
        : new Date(Date.now() - daysAgo * DAY_MS).toISOString(),
    lastCheckedAt: null,
    createdTime: "2026-03-01T12:00:00.000Z",
  };
}

const PLAYER: ManagedPlayer = {
  id: 4,
  alias: "Oakheart",
  discordId: VIEWER,
  discordUser: linked,
  creatorDiscordId: VIEWER,
  creatorDiscordUser: {
    ...linked,
    username: "northstar",
    displayName: "Northstar",
  },
  createdTime: "2026-03-01T12:00:00.000Z",
  updatedTime: "2026-11-20T12:00:00.000Z",
  accounts: [account(1, "Oakheart", 0.1), account(2, "OakSmurf", 40)],
  subscriptions: [
    {
      id: 1,
      channelId: MATCH_REPORTS,
      creatorDiscordId: VIEWER,
      creatorDiscordUser: {
        ...linked,
        username: "northstar",
        displayName: "Northstar",
      },
      createdTime: "2026-03-01T12:00:00.000Z",
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: ["solo", "flex"] }],
      },
      isMuted: false,
    },
    {
      id: 2,
      channelId: RANKED_ONLY,
      creatorDiscordId: VIEWER,
      creatorDiscordUser: {
        ...linked,
        username: "northstar",
        displayName: "Northstar",
      },
      createdTime: "2026-03-01T12:00:00.000Z",
      filters: null,
      isMuted: true,
    },
  ],
  competitions: [
    {
      id: 1,
      status: "JOINED",
      invitedBy: null,
      invitedByUser: null,
      invitedAt: null,
      joinedAt: "2026-12-01T12:00:00.000Z",
      leftAt: null,
      competition: {
        id: CompetitionIdSchema.parse(11),
        title: "January climb",
        visibility: "OPEN",
        isCancelled: false,
        seasonId: null,
        status: "ACTIVE",
        startDate: "2026-12-01T12:00:00.000Z",
        endDate: new Date(Date.now() + 9 * DAY_MS).toISOString(),
      },
    },
  ],
};

const meta = {
  title: "Manage/Player",
  component: PlayerManageView,
  parameters: { layout: "fullscreen", seedQueries: [manageWorld()] },
  args: {
    guildId: MANAGE_GUILD_ID,
    alias: "Oakheart",
    player: PLAYER,
    channels: [
      { id: MATCH_REPORTS, name: "match-reports" },
      { id: RANKED_ONLY, name: "ranked-only" },
    ],
    perms: createPermissionSet(ALL_PERMISSIONS),
    writes,
    error: null,
    setError: ignore,
    stale: null,
    dialog: undefined,
    setDialog: ignore,
    onMoveAccount: ignore,
    refresh: ignore,
    onIdentityChange: ignore,
  },
} satisfies Meta<typeof PlayerManageView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Manage: Story = {};

export const Bare: Story = {
  args: {
    player: {
      ...PLAYER,
      discordId: null,
      discordUser: null,
      accounts: [account(3, null, null)],
      subscriptions: [],
    },
  },
};

export const ReadOnly: Story = {
  args: { perms: createPermissionSet([P("players", "read")]) },
};

export const LongNames: Story = {
  args: {
    alias: LONG,
    player: { ...PLAYER, accounts: [account(1, "Featherstonehaugh", 2)] },
    channels: [
      { id: MATCH_REPORTS, name: "match-reports-for-the-late-group" },
      { id: RANKED_ONLY, name: "ranked-only" },
    ],
  },
};
