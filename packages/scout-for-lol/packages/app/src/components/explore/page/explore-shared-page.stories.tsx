import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ExploreTranscriptSchema,
  MatchLoadoutSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/data";
import {
  rankedRateResult,
  storyConversation,
} from "#src/lib/storybook/story-fixtures.ts";
import { seedMatchTimeline } from "./explore-match-timeline.fixture.ts";
import { matchCard } from "./explore-match.fixture.ts";
import { ExploreMatchPage } from "./explore-match-page.tsx";
import { ExploreSharedPage } from "./explore-shared-page.tsx";

/**
 * What an Explore chat links to: the chat itself, opened by someone it was
 * shared with, and one game it read. Everything here is synthetic.
 */
const meta = {
  title: "Explore/Shared and match pages",
  component: ExploreSharedPage,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ExploreSharedPage>;

export default meta;

type Story = StoryObj<typeof meta>;

const MATCH_ID = RiotMatchIdSchema.parse("NA1_5635906026");

const CARD = matchCard("L", MATCH_ID);

const MATCH = {
  ...CARD.match,
  roleMatchups: null,
  teams: CARD.match.teams.map((team) => ({
    ...team,
    participants: team.participants.map((participant) => ({
      ...participant,
      loadout: MatchLoadoutSchema.parse({
        itemIds: [6655, 3020, 3089, 3157, 0, 0, 3363],
        summonerSpellIds: [4, 14],
        runes: null,
      }),
    })),
  })),
};

const TRANSCRIPT = ExploreTranscriptSchema.parse({
  conversation: storyConversation(
    "11111111-1111-4111-8111-111111111111",
    "Who should I duo with?",
    6,
  ),
  messages: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      role: "user",
      content: "Who should I duo with?",
      createdAt: "2026-08-14T12:00:00.000Z",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      role: "assistant",
      content: "You win most with **RiverQuartz**. This was your best game.",
      queryText: "FROM match_participants SELECT player, AVG(win::INT)",
      createdAt: "2026-08-14T12:00:30.000Z",
      matchCards: [CARD],
      ...rankedRateResult({
        rows: [
          { name: "RiverQuartz", won: 16, games: 24 },
          { name: "TidalWren", won: 11, games: 19 },
        ],
      }),
    },
  ],
});

export const SharedChat: Story = {
  args: {
    state: { status: "ready", transcript: TRANSCRIPT },
    shareToken: "a".repeat(32),
  },
};

/** The link was revoked, or never was one. */
export const SharedChatUnavailable: Story = {
  args: {
    state: {
      status: "error",
      message: "This conversation is not shared, or the link has been revoked.",
    },
    shareToken: "a".repeat(32),
  },
};

export const MatchTimeline: Story = {
  args: SharedChat.args,
  parameters: {
    routerEntries: ["/?view=timeline"],
    seedQueries: [seedMatchTimeline(MATCH_ID)],
  },
  render: () => <ExploreMatchPage matchId={MATCH_ID} match={MATCH} />,
};

export const MatchDetails: Story = {
  args: SharedChat.args,
  render: () => <ExploreMatchPage matchId={MATCH_ID} match={MATCH} />,
};
