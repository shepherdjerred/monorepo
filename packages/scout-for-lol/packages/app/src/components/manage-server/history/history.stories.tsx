import type { Meta, StoryObj } from "@storybook/react-vite";
import { HistoryView } from "#src/components/manage-server/history/history-view.tsx";
import {
  MANAGE_GUILD_ID,
  manageWorld,
  MATCH_REPORTS,
  RANKED_ONLY,
} from "#src/lib/storybook/manage-server-seeds.ts";

const NORTHSTAR = "100000000000000001";
const RIVER = "100000000000000102";
const OAKHEART = "100000000000000103";
const LONG = "Maximilian Featherstonehaugh III";

const DAY_MS = 86_400_000;

// The story only shows the button.
function ignore() {
  return;
}

function at(daysAgo: number, hour: number, minute: number): string {
  const day = new Date(Date.now() - daysAgo * DAY_MS);
  day.setHours(hour, minute, 0, 0);
  return day.toISOString();
}

/** An entry as the log stores it; the ids it has no use for stay empty. */
function entry(
  id: number,
  by: { actor: string; createdAt: string },
  change: { action: string; payload: Record<string, unknown> },
  targetChannelId: string | null = null,
) {
  return {
    id,
    actorDiscordId: by.actor,
    createdAt: by.createdAt,
    ...change,
    targetChannelId,
    targetPlayerId: null,
    targetAccountId: null,
  };
}

const ENTRIES = [
  entry(
    5,
    { actor: RIVER, createdAt: at(1, 18, 15) },
    {
      action: "SUBSCRIPTION_SET_MUTED",
      payload: { alias: "Sable", isMuted: true },
    },
    MATCH_REPORTS,
  ),
  entry(
    4,
    { actor: RIVER, createdAt: at(1, 18, 12) },
    { action: "SUBSCRIPTION_ADD", payload: { alias: "Sable" } },
    MATCH_REPORTS,
  ),
  entry(
    3,
    { actor: OAKHEART, createdAt: at(3, 21, 40) },
    { action: "REPORT_CREATE", payload: { title: "Most played champions" } },
  ),
  entry(
    2,
    { actor: NORTHSTAR, createdAt: at(3, 21, 31) },
    {
      action: "ROLE_GRANT",
      payload: { targetUserId: OAKHEART, permissions: ["reports:create"] },
    },
  ),
  entry(
    1,
    { actor: NORTHSTAR, createdAt: at(3, 20, 2) },
    {
      action: "SUBSCRIPTION_MOVE",
      payload: { alias: "Vesper", toChannelId: RANKED_ONLY },
    },
  ),
];

const NAMES = new Map([
  [NORTHSTAR, "Northstar"],
  [RIVER, "RiverQuartz"],
  [OAKHEART, "Oakheart"],
]);

const meta = {
  title: "Manage/History",
  component: HistoryView,
  parameters: { layout: "fullscreen", seedQueries: [manageWorld()] },
  args: {
    guildId: MANAGE_GUILD_ID,
    entries: ENTRIES,
    viewerId: NORTHSTAR,
    channel: (id): string =>
      id === RANKED_ONLY ? "#ranked-only" : "#match-reports",
    person: (id) => NAMES.get(id),
    more: undefined,
  },
} satisfies Meta<typeof HistoryView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Changes: Story = {};

export const Empty: Story = { args: { entries: [] } };

export const LongNames: Story = {
  args: {
    person: () => LONG,
    channel: (): string => "#match-reports-for-the-late-group",
    more: { pending: false, load: ignore },
  },
};
