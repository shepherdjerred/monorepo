import { P } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AppRouter } from "@scout-for-lol/backend/trpc/router/index.ts";
import { useQueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { screen, userEvent } from "storybook/test";
import { AddToChannelsDialog } from "#src/components/manage-server/add-to-channels-dialog.tsx";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  MANAGE_GUILD_ID,
  MATCH_REPORTS,
  manageWorld,
  RANKED_ONLY,
} from "#src/lib/storybook/manage-server-seeds.ts";
import { ChannelView } from "#src/components/manage-server/channel-view.tsx";
import { ServerOverviewView } from "#src/components/manage-server/server-overview-view.tsx";

const LONG = "Maximilian Featherstonehaugh III";

/** Takes every send but those for the ranked channel. */
const partlyFailing = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
      fetch: (_url, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        const failed = body.includes(RANKED_ONLY);
        return Promise.resolve(
          Response.json(
            failed
              ? [
                  {
                    error: {
                      message: "Scout can’t post there",
                      code: -32_603,
                      data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
                    },
                  },
                ]
              : [{ result: { data: { kind: "added", allChannelIds: [] } } }],
            { status: failed ? 500 : 200 },
          ),
        );
      },
    }),
  ],
});

// The story ends on the result lines, so closing does nothing.
function ignore() {
  return;
}

function PartlyFailingAdd() {
  return (
    <TRPCProvider trpcClient={partlyFailing} queryClient={useQueryClient()}>
      <p>Adding two players to two channels.</p>
      <AddToChannelsDialog
        guildId={MANAGE_GUILD_ID}
        channels={[
          { id: MATCH_REPORTS, name: "match-reports" },
          { id: RANKED_ONLY, name: "ranked-only" },
        ]}
        channelsLoading={false}
        usedChannelIds={new Set([MATCH_REPORTS])}
        players={["RiverQuartz", "Northstar"]}
        initialPlayers={["RiverQuartz", "Northstar"]}
        initialChannels={[MATCH_REPORTS, RANKED_ONLY]}
        onClose={ignore}
        onDone={ignore}
      />
    </TRPCProvider>
  );
}

const meta = {
  title: "Manage/Server",
  component: ServerOverviewView,
  parameters: { seedQueries: [manageWorld({ failing: true })] },
  args: {
    guildId: MANAGE_GUILD_ID,
    server: {
      name: "Rift Study Group",
      ownerName: "Northstar",
      more: [],
    },
  },
} satisfies Meta<typeof ServerOverviewView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Overview: Story = {};

export const Empty: Story = {
  parameters: { seedQueries: [manageWorld({ names: [] })] },
};

export const Loading: Story = {
  parameters: {
    seedQueries: [],
  },
};

export const ReadOnly: Story = {
  parameters: {
    seedQueries: [
      manageWorld({
        isOwner: false,
        permissions: [P("subscriptions", "read"), P("reports", "read")],
      }),
    ],
  },
  args: {
    server: { name: "Rift Study Group", ownerName: undefined, more: [] },
  },
};

export const LongNames: Story = {
  parameters: {
    seedQueries: [
      manageWorld({
        matchChannelName: "match-reports-for-the-late-group",
        serverName: LONG,
        names: [LONG, "Northstar", "Aleksandrina Vanterpool-Quist"],
      }),
    ],
  },
  args: {
    server: {
      name: LONG,
      ownerName: "Northstar",
      more: [
        { to: `/g/${MANAGE_GUILD_ID}/hall-of-fame`, label: "Hall settings" },
        { to: `/duels/${MANAGE_GUILD_ID}`, label: "Duels" },
      ],
    },
  },
};

export const Channel: Story = {
  render: () => (
    <ChannelView
      guildId={MANAGE_GUILD_ID}
      channelId={MATCH_REPORTS}
      serverName="Rift Study Group"
    />
  ),
};

export const AddToChannelsPartlyFailed: Story = {
  render: () => <PartlyFailingAdd />,
  // Sends the form, so the picture shows what failed.
  play: async () => {
    await userEvent.click(await screen.findByRole("button", { name: "Add" }));
  },
};
