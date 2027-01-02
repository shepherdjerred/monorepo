import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  P,
  ReportIdSchema,
} from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { createMemoryRouter, RouterProvider } from "react-router";
import { SERVER_PRESETS } from "#src/lib/reports/report-choices.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import { NewReport } from "./new-report.tsx";
import { ReportEdit } from "./report-edit.tsx";

const GUILD_ID = DiscordGuildIdSchema.parse("377554990325301252");
const CHANNEL_ID = DiscordChannelIdSchema.parse("1102938475610293847");
const REPORT_ID = ReportIdSchema.parse(7);

const seedForms: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: GUILD_ID,
      name: "Rift Study Group",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      permissions: [P("players", "read"), P("reports", "create")],
    },
  ]);
  queryClient.setQueryData(
    trpc.guild.listChannels.queryOptions({ guildId: GUILD_ID }).queryKey,
    [
      { id: CHANNEL_ID, name: "match-reports", parentId: null },
      {
        id: DiscordChannelIdSchema.parse("1102938475610293848"),
        name: "weekly-recaps-for-everyone-who-plays-ranked-on-the-weekend",
        parentId: null,
      },
    ],
  );
};

const PLAYER: NonNullable<RouterOutputs["player"]["getCurrentLinkedPlayer"]> = {
  id: 1,
  alias: "Northstar",
  discordId: null,
  discordUser: null,
  creatorDiscordId: "1",
  creatorDiscordUser: null,
  createdTime: "2026-12-01T00:00:00.000Z",
  updatedTime: "2026-12-01T00:00:00.000Z",
  accounts: [
    {
      id: 1,
      alias: "Northstar",
      puuid: LeaguePuuidSchema.parse("p".repeat(78)),
      region: "AMERICA_NORTH",
      riotGameName: "Northstar",
      riotTagLine: "NA1",
      lastMatchTime: null,
      lastCheckedAt: null,
    },
  ],
  subscriptions: [],
  competitions: [],
};

const seedLinkedPlayer: StorySeed = (trpc, queryClient) => {
  seedForms(trpc, queryClient);
  queryClient.setQueryData(
    trpc.player.getCurrentLinkedPlayer.queryOptions({ guildId: GUILD_ID })
      .queryKey,
    PLAYER,
  );
};

const seedReport: StorySeed = (trpc, queryClient) => {
  seedForms(trpc, queryClient);
  queryClient.setQueryData(
    trpc.report.get.queryOptions({ guildId: GUILD_ID, reportId: REPORT_ID })
      .queryKey,
    {
      report: {
        id: REPORT_ID,
        serverId: GUILD_ID,
        ownerId: DiscordAccountIdSchema.parse("377554990325301299"),
        channelId: CHANNEL_ID,
        title: "Who climbed",
        description: null,
        queryText: SERVER_PRESETS[0]?.query ?? "",
        isEnabled: true,
        isSystemManaged: false,
        systemSource: null,
        sourceCompetitionId: null,
        cronExpression: "0 9 * * 0",
        scheduleTimezone: "America/Los_Angeles",
        nextScheduledRunAt: null,
        lastScheduledRunAt: null,
        lastScheduledLocalDate: null,
        lastRunStatus: null,
        lastRunError: null,
        createdTime: "2026-12-01T00:00:00.000Z",
        updatedTime: "2026-12-01T00:00:00.000Z",
        revision: 1,
      },
      runs: [],
    },
  );
};

function Route(props: { path: string; entry: string; page: React.ReactNode }) {
  const router = createMemoryRouter(
    [{ path: props.path, element: props.page }],
    { initialEntries: [props.entry] },
  );
  return <RouterProvider router={router} />;
}

const meta = {
  title: "Report/Forms",
  component: NewReport,
  parameters: { router: "none" },
} satisfies Meta<typeof NewReport>;

export default meta;

type Story = StoryObj<typeof meta>;

export const New: Story = {
  parameters: { seedQueries: [seedLinkedPlayer] },
  render: () => (
    <Route
      path="/g/:guildId/reports/new"
      entry={`/g/${GUILD_ID}/reports/new`}
      page={<NewReport />}
    />
  ),
};

export const Edit: Story = {
  parameters: { seedQueries: [seedReport] },
  render: () => (
    <Route
      path="/g/:guildId/reports/:reportId/edit"
      entry={`/g/${GUILD_ID}/reports/7/edit`}
      page={<ReportEdit />}
    />
  ),
};
