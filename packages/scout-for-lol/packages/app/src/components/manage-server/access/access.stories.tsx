import { createPermissionSet, permissionsForRole } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AccessView } from "#src/components/manage-server/access/access-view.tsx";
import { toggleArea } from "#src/lib/server/access-areas.ts";
import {
  MANAGE_GUILD_ID,
  manageWorld,
} from "#src/lib/storybook/manage-server-seeds.ts";

const VIEWER = "100000000000000001";
const LONG = "Maximilian Featherstonehaugh III";

function ignore() {
  return;
}

const PEOPLE = [
  {
    discordUserId: "100000000000000102",
    username: "RiverQuartz",
    role: "admin" as const,
    permissions: permissionsForRole("admin"),
  },
  {
    discordUserId: "100000000000000103",
    username: "Oakheart",
    role: "custom" as const,
    permissions: toggleArea(toggleArea([], "reports"), "competitions"),
  },
];

const meta = {
  title: "Manage/Access",
  component: AccessView,
  parameters: { layout: "fullscreen", seedQueries: [manageWorld()] },
  args: {
    guildId: MANAGE_GUILD_ID,
    members: PEOPLE,
    viewerId: VIEWER,
    adminName: "Northstar",
    perms: createPermissionSet(permissionsForRole("admin")),
    canGrant: true,
    canRevoke: true,
    error: null,
    givePending: false,
    savePending: false,
    removePending: false,
    onGive: ignore,
    onSave: ignore,
    onRemove: ignore,
  },
} satisfies Meta<typeof AccessView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const People: Story = {};

export const Changing: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", { name: "Change Oakheart’s access" }),
    );
    await expect(
      canvas.getByRole("button", { name: "Remove access" }),
    ).toBeVisible();
  },
};

export const ReadOnly: Story = {
  args: { canGrant: false, canRevoke: false, adminName: undefined },
};

export const Empty: Story = { args: { members: [], adminName: undefined } };

export const LongNames: Story = {
  args: {
    adminName: LONG,
    members: PEOPLE.map((member) => ({ ...member, username: LONG })),
    error: 'You need "Grant access" to do that.',
  },
};
