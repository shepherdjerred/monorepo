import { P } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  MANAGE_GUILD_ID,
  MATCH_REPORTS,
  manageWorld,
} from "#src/lib/storybook/manage-server-seeds.ts";
import { ChannelView } from "#src/components/manage-server/channel-view.tsx";
import { ServerOverviewView } from "#src/components/manage-server/server-overview-view.tsx";

const LONG = "Maximilian Featherstonehaugh III";

const meta = {
  title: "Manage/Server",
  component: ServerOverviewView,
  parameters: { seedQueries: [manageWorld({ failing: true })] },
  args: {
    guildId: MANAGE_GUILD_ID,
    server: {
      name: "Rift Study Group",
      ownerName: "Northstar",
      more: [{ to: "/welcome", label: "Setup guide" }],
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
        serverName: LONG,
        names: [LONG, "Northstar", "Aleksandrina Vanterpool-Quist"],
      }),
    ],
  },
  args: {
    server: {
      name: LONG,
      ownerName: "Northstar",
      more: [{ to: "/welcome", label: "Setup guide" }],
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
