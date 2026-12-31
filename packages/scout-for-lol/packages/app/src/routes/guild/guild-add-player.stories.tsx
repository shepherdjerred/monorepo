import type { Meta, StoryObj } from "@storybook/react-vite";
import { AddPlayerPage } from "#src/components/manage-server/add-player-page.tsx";
import {
  MANAGE_GUILD_ID,
  manageWorld,
} from "#src/lib/storybook/manage-server-seeds.ts";

const meta = {
  title: "Manage/Add a player",
  component: AddPlayerPage,
  parameters: { layout: "fullscreen", seedQueries: [manageWorld()] },
  args: { guildId: MANAGE_GUILD_ID, initialChannelId: undefined },
} satisfies Meta<typeof AddPlayerPage>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Form: Story = {};

export const LongServerName: Story = {
  parameters: {
    seedQueries: [
      manageWorld({
        serverName: "The Extremely Long Server Name Co",
        matchChannelName: "match-reports-for-the-late-group",
      }),
    ],
  },
};
