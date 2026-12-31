import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AppRouter } from "@scout-for-lol/backend/trpc/router/index.ts";
import { useQueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { expect, userEvent, within } from "storybook/test";
import { PlayerListPage } from "#src/components/player/list/player-list-page.tsx";
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  MANAGE_GUILD_ID,
  MATCH_REPORTS,
  manageWorld,
  RANKED_ONLY,
} from "#src/lib/storybook/manage-server-seeds.ts";
import {
  type StorySeed,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";

const NAMES = [
  "Lanternfish",
  "Lumen",
  "Marrow",
  "Northstar",
  "Oakheart",
  "Quillon",
  "RiverQuartz",
  "Sable",
  "TidalWren",
  "Vesper",
  "Wickerby",
  "Yarrow",
  "Zephyrine",
  "Bramblewick",
];

/** The signed-in person in the management stories. */
const VIEWER = "100000000000000007";

function players(names: readonly string[]): StorySeed {
  return (trpc, client) => {
    client.setQueryData(
      everyPlayerOptions({
        client: storyTrpcClient,
        pathKey: trpc.player.listPlayers.pathKey(),
        guildId: MANAGE_GUILD_ID,
      }).queryKey,
      names.toSorted().map((alias, index) => ({
        id: index + 1,
        alias,
        discordId: alias === "Northstar" ? VIEWER : null,
        discordUser: null,
        updatedTime: "2026-01-05T12:00:00.000Z",
        accountCount: (index % 3) + (index % 7 === 6 ? 0 : 1),
        subscriptionCount: 1,
        channelIds:
          index % 5 === 4
            ? []
            : index % 3 === 0
              ? [MATCH_REPORTS, RANKED_ONLY]
              : [MATCH_REPORTS],
      })),
    );
    client.setQueryData(
      trpc.player.getCurrentLinkedPlayer.queryOptions({
        guildId: MANAGE_GUILD_ID,
      }).queryKey,
      names.includes("Northstar")
        ? {
            id: 4,
            alias: "Northstar",
            discordId: DiscordAccountIdSchema.parse(VIEWER),
            discordUser: null,
            creatorDiscordId: VIEWER,
            creatorDiscordUser: null,
            createdTime: "2026-01-05T12:00:00.000Z",
            updatedTime: "2026-01-05T12:00:00.000Z",
            accounts: [],
            subscriptions: [],
            competitions: [],
          }
        : null,
    );
  };
}

const failing = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
      fetch: () =>
        Promise.resolve(
          Response.json(
            [
              {
                error: {
                  message: "The server did not answer.",
                  code: -32_603,
                  data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
                },
              },
            ],
            { status: 500 },
          ),
        ),
    }),
  ],
});

function Failing() {
  return (
    <TRPCProvider trpcClient={failing} queryClient={useQueryClient()}>
      <PlayerListPage guildId={MANAGE_GUILD_ID} />
    </TRPCProvider>
  );
}

const meta = {
  title: "Manage/Players",
  component: PlayerListPage,
  parameters: {
    layout: "fullscreen",
    seedQueries: [manageWorld(), players(NAMES)],
  },
  args: { guildId: MANAGE_GUILD_ID },
} satisfies Meta<typeof PlayerListPage>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Full: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      await canvas.findByRole("searchbox", { name: "Search players" }),
      "quartz",
    );
    await expect(
      canvas.getByRole("link", { name: "Open RiverQuartz" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("link", { name: "Open Vesper" }),
    ).not.toBeInTheDocument();
    await userEvent.clear(canvas.getByRole("searchbox"));
    canvas.getByRole("searchbox").blur();
  },
};

export const LongNames: Story = {
  parameters: {
    seedQueries: [
      manageWorld({
        serverName: "The Extraordinarily Long Named Summoners Society",
        matchChannelName: "match-reports-for-absolutely-everybody-here",
      }),
      players([
        "Maximilian Featherstonehaugh III",
        "Asummonernamemuchtoolongtofitononeline",
        "Northstar",
      ]),
    ],
  },
};

export const Empty: Story = {
  parameters: { seedQueries: [manageWorld(), players([])] },
};

export const Many: Story = {
  parameters: {
    seedQueries: [
      manageWorld(),
      players(
        Array.from(
          { length: 128 },
          (_, index) =>
            `${NAMES[index % NAMES.length] ?? "Lumen"} ${(index + 1).toString()}`,
        ),
      ),
    ],
  },
};

export const ReadOnly: Story = {
  parameters: {
    seedQueries: [
      manageWorld({
        isOwner: false,
        permissions: [
          { resource: "players", action: "read" },
          { resource: "accounts", action: "read" },
          { resource: "subscriptions", action: "read" },
        ],
      }),
      players(NAMES),
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("link", { name: "Open Vesper" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("link", { name: "Add a player" }),
    ).not.toBeInTheDocument();
  },
};

export const Failed: Story = {
  render: () => <Failing />,
  parameters: { seedQueries: [manageWorld()] },
};
