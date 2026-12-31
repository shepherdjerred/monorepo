import {
  DiscordChannelIdSchema,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { SubscriptionChannelDialog } from "./subscription-channel-dialog.tsx";
import { SubscriptionFilterDialog } from "./subscription-filter-dialog.tsx";
import {
  placeholderAvatar,
  STORY_GUILD_ID,
  STORY_CHANNELS,
} from "#src/lib/storybook/story-fixtures.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";

/** Stories have no backend, so every handler is deliberately inert. */
function noop(): void {
  // Intentionally empty.
}

const GUILD_ID = STORY_GUILD_ID;
const CHANNELS = STORY_CHANNELS;

/**
 * The Riot ID and Discord member pickers only query once two characters are
 * typed, so these seeds answer the searches for "Bald" — typing that into
 * either field inside the dialog surfaces real rows instead of a spinner.
 */
const SEARCH_QUERY = "Bald";

const seedPickers: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.riot.searchSummoners.queryOptions({
      guildId: GUILD_ID,
      query: SEARCH_QUERY,
      region: "AMERICA_NORTH",
    }).queryKey,
    [
      {
        gameName: "Bald Bard",
        tagLine: "NA1",
        region: "AMERICA_NORTH",
        tier: "GOLD",
        avatar: null,
        source: "index",
      },
      {
        gameName: "Bald Bard",
        tagLine: "EUW",
        region: "EU_WEST",
        tier: "PLATINUM",
        avatar: null,
        source: "opgg",
      },
    ],
  );
  queryClient.setQueryData(
    trpc.discord.searchMembers.queryOptions({
      guildId: GUILD_ID,
      query: SEARCH_QUERY,
    }).queryKey,
    [
      {
        id: "193138290672074762",
        username: "baldbard",
        displayName: "Bald Bard",
        avatar: placeholderAvatar("#5865f2"),
      },
    ],
  );
};

const RANKED_FILTERS: SubscriptionFilterSpec = {
  version: 1,
  filters: [{ type: "queue", queues: ["solo", "flex"] }],
};

const meta = {
  title: "Subscription/Dialogs",
  tags: ["autodocs"],
  parameters: { seedQueries: [seedPickers] },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * Every story renders its dialog open. Only non-focusable text sits outside it:
 * Radix marks the story root `aria-hidden` while a dialog is open, so a
 * focusable sibling would fail the `aria-hidden-focus` axe rule.
 */
function Caption(props: { children: string }) {
  return <p className="text-sm text-scout-subtle">{props.children}</p>;
}

export const MoveChannel: Story = {
  render: () => (
    <>
      <Caption>Move an existing subscription to another channel.</Caption>
      <SubscriptionChannelDialog
        guildId={GUILD_ID}
        channels={CHANNELS}
        action={{
          kind: "move",
          alias: "bald",
          fromChannelId: CHANNELS[0]?.id ?? "",
        }}
        onOpenChange={noop}
        onDone={noop}
      />
    </>
  ),
};

export const AddChannel: Story = {
  render: () => (
    <>
      <Caption>Subscribe an existing player in a second channel.</Caption>
      <SubscriptionChannelDialog
        guildId={GUILD_ID}
        channels={CHANNELS}
        action={{ kind: "add-channel", alias: "vaughn" }}
        onOpenChange={noop}
        onDone={noop}
      />
    </>
  ),
};

export const EditFilters: Story = {
  render: () => (
    <>
      <Caption>Edit the queue filters for one subscription.</Caption>
      <SubscriptionFilterDialog
        guildId={GUILD_ID}
        channels={CHANNELS}
        action={{
          kind: "edit",
          alias: "bald",
          channelId: DiscordChannelIdSchema.parse(CHANNELS[1]?.id ?? ""),
          initial: RANKED_FILTERS,
        }}
        onOpenChange={noop}
        onDone={noop}
      />
    </>
  ),
};

export const BulkFilters: Story = {
  render: () => (
    <>
      <Caption>Apply one queue filter to a whole channel.</Caption>
      <SubscriptionFilterDialog
        guildId={GUILD_ID}
        channels={CHANNELS}
        action={{ kind: "bulk" }}
        onOpenChange={noop}
        onDone={noop}
      />
    </>
  ),
};
