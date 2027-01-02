import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { manageWorld } from "#src/lib/storybook/manage-server-seeds.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import { ManageServers } from "#src/routes/manage-servers.tsx";

const noLadders: StorySeed = (trpc, client) => {
  client.setQueryData(trpc.consumerPlayer.status.queryOptions().queryKey, {
    state: "no_shared_guild",
  });
};

const twoServers: StorySeed = (trpc, client) => {
  const key = trpc.guild.listManageable.queryOptions().queryKey;
  const [first] = client.getQueryData(key) ?? [];
  if (first === undefined) return;
  const long = {
    ...first,
    id: DiscordGuildIdSchema.parse("1337623164146155593"),
    name: "The Extremely Long Server Name Co",
    isOwner: false,
    permissions: [],
  };
  client.setQueryData(key, [first, long]);
  client.setQueryData(trpc.consumerPlayer.status.queryOptions().queryKey, {
    state: "available",
    servers: "available",
    guildCount: 1,
  });
  client.setQueryData(trpc.consumerGuild.list.queryOptions().queryKey, [
    { id: first.id, name: first.name, icon: null },
  ]);
};

const noServers: StorySeed = (trpc, client) => {
  client.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, []);
};

const meta = {
  title: "Manage/Your servers",
  component: ManageServers,
  parameters: { seedQueries: [manageWorld(), noLadders] },
} satisfies Meta<typeof ManageServers>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Servers: Story = {
  parameters: { seedQueries: [manageWorld(), twoServers] },
};

export const Empty: Story = {
  parameters: { seedQueries: [noServers, noLadders] },
};

export const Loading: Story = {
  parameters: { seedQueries: [] },
};
