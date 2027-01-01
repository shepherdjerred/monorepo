import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ALL_PERMISSIONS,
  DiscordGuildIdSchema,
  ExploreMessageSchema,
  ExploreTraceEntrySchema,
  type ExploreMessage,
  type ExploreTraceEntry,
} from "@scout-for-lol/data";
import {
  STORY_GUILD_ID,
  championWinRatePreview,
  championWinRateRow,
  rankedRateResult,
  storyConversation,
} from "#src/lib/storybook/story-fixtures.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import {
  createPendingTurn,
  type ExplorePendingTurn,
} from "#src/lib/explore/explore-turn-state.ts";
import { ExploreComposer } from "#src/components/explore/explore-composer.tsx";
import {
  MAKING_EXPIRES_AT,
  MAKING_INTENT_ID,
  seedMaking,
} from "./explore-making.fixture.ts";
import { ExploreLanding } from "./explore-landing.tsx";
import { ExploreShareRow } from "#src/components/explore/explore-share.tsx";
import { ExploreThread } from "./explore-thread.tsx";
import { ExploreErrorBanner } from "#src/components/explore/transcript/explore-error-banner.tsx";

/**
 * Explore as a whole page: before a question, while Scout works, and the
 * answers it can give. Everything here is synthetic.
 */
const meta = {
  title: "Explore/Page",
  component: ExploreThread,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ExploreThread>;

export default meta;

type Story = StoryObj<typeof meta>;

const CHAT_ID = "11111111-1111-4111-8111-111111111111";
const DAY = 24 * 60;

const CHATS = [
  storyConversation(CHAT_ID, "Who should I duo with?", 6),
  storyConversation(crypto.randomUUID(), "What went wrong last night?", DAY),
  {
    ...storyConversation(
      crypto.randomUUID(),
      "Best bans against Quillon",
      2 * DAY,
    ),
    shareToken: "a".repeat(32),
  },
  storyConversation(crypto.randomUUID(), "Ahri win rate by patch", 34 * DAY),
  storyConversation(crypto.randomUUID(), "Longest losing streak", 36 * DAY),
  storyConversation(
    crypto.randomUUID(),
    "Which support fits my ADC?",
    37 * DAY,
  ),
];

const seedChats: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.explore.list.queryOptions().queryKey, CHATS);
};

const seedAbilities: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.dares.status.queryOptions().queryKey, {
    state: "available",
    guilds: [
      { id: STORY_GUILD_ID, name: "Rift Study Group", daresAvailable: true },
    ],
  });
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: DiscordGuildIdSchema.parse(STORY_GUILD_ID),
      name: "Rift Study Group",
      icon: null,
      isDiscordAdmin: true,
      permissions: [...ALL_PERMISSIONS],
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      isOwner: true,
    },
  ]);
};

function noop(): void {
  // Story callbacks: the catalog drives no navigation, mutation or stream.
}

function composer(input: { active?: boolean; landing?: boolean } = {}) {
  return (
    <ExploreComposer
      active={input.active ?? false}
      restoredDraft={null}
      onAsk={() => Promise.resolve(true)}
      onStop={noop}
      placeholder={
        input.landing === true ? "Who should I duo with?" : "Ask something else"
      }
    />
  );
}

function question(id: string, content: string): ExploreMessage {
  return ExploreMessageSchema.parse({
    id,
    role: "user",
    content,
    createdAt: "2026-08-14T12:00:00.000Z",
  });
}

function answer(overrides: Record<string, unknown>): ExploreMessage {
  return ExploreMessageSchema.parse({
    id: crypto.randomUUID(),
    role: "assistant",
    content: "",
    queryText: "FROM match_participants SELECT player, AVG(win::INT)",
    guildIds: [STORY_GUILD_ID],
    createdAt: "2026-08-14T12:00:30.000Z",
    ...overrides,
  });
}

const DUO = question(
  "33333333-3333-4333-8333-333333333333",
  "Who should I duo with?",
);

const RING_ANSWER = answer({
  content:
    "You win most with **RiverQuartz**, usually with them on support and you in mid.",
  followUps: ["What about Flex?", "How do we do on red side?"],
  ...rankedRateResult({
    rows: [
      { name: "RiverQuartz", won: 16, games: 24 },
      { name: "TidalWren", won: 11, games: 19 },
      { name: "Oakheart", won: 5, games: 11 },
    ],
  }),
});

const CHAT_ACTIONS = {
  shared: false,
  sharing: false,
  revoking: false,
  onShare: noop,
  onRevoke: noop,
  onExport: noop,
  reportGuildIds: new Set<string>([STORY_GUILD_ID]),
};

function raw(value: unknown) {
  return value === undefined ? null : { kind: "value", value, byteLength: 40 };
}

function traceStep(input: {
  toolName: string;
  status: "running" | "succeeded";
  rawInput?: unknown;
  rawOutput?: unknown;
}): ExploreTraceEntry {
  return ExploreTraceEntrySchema.parse({
    toolCallId: `call-${input.toolName}`,
    toolName: input.toolName,
    message: "Working.",
    status: input.status,
    durationMs: null,
    details: null,
    rawInput: raw(input.rawInput),
    rawOutput: raw(input.rawOutput),
  });
}

const WORKING: ExplorePendingTurn = {
  ...createPendingTurn({
    conversationId: CHAT_ID,
    question: "Who should I duo with?",
    leafIdAtStart: null,
  }),
  runId: "22222222-2222-4222-8222-222222222222",
  trace: [
    traceStep({
      toolName: "resolve_player",
      status: "succeeded",
      rawInput: { query: "RiverQuartz" },
      rawOutput: { candidates: [{}] },
    }),
    traceStep({ toolName: "run_report_query", status: "running" }),
  ],
};

const THREAD_ARGS = {
  conversationId: CHAT_ID,
  title: "Who should I duo with?",
  voice: false,
  loading: false,
  messages: [DUO, RING_ANSWER],
  pendingTurn: null,
  turnActive: false,
  actions: {
    onFollowUp: noop,
    onEdit: noop,
    onRegenerate: noop,
    onRetry: noop,
    onSelectVersion: noop,
  },
  chat: CHAT_ACTIONS,
  error: null,
  shareLink: null,
  composer: composer(),
  onOpenChats: noop,
  onNew: noop,
} satisfies React.ComponentProps<typeof ExploreThread>;

const THREAD_PARAMETERS = {
  routerEntries: [`/explore/${CHAT_ID}`],
  seedQueries: [seedChats, seedAbilities],
};

export const Landing: Story = {
  args: THREAD_ARGS,
  parameters: { seedQueries: [seedChats, seedAbilities] },
  render: () => (
    <ExploreLanding
      composer={composer({ landing: true })}
      error={null}
      disabled={false}
      onAsk={noop}
      onSeeAll={noop}
    />
  ),
};

/** No chats yet, and nothing this reader may create. */
export const LandingFirstVisit: Story = {
  ...Landing,
  parameters: { seedQueries: [] },
};

export const Working: Story = {
  args: {
    ...THREAD_ARGS,
    messages: [],
    pendingTurn: WORKING,
    turnActive: true,
    chat: undefined,
    composer: composer({ active: true }),
  },
  parameters: THREAD_PARAMETERS,
};

/** A share of a whole, with the counts behind it: a ring and bars. */
export const AnswerWithRing: Story = {
  args: THREAD_ARGS,
  parameters: THREAD_PARAMETERS,
};

/** Shared, so the open chat says so and offers the link again. */
export const AnswerShared: Story = {
  args: {
    ...THREAD_ARGS,
    chat: { ...CHAT_ACTIONS, shared: true },
    shareLink: (
      <ExploreShareRow
        shareLink={`https://scout-for-lol.com/app/explore/s/${"a".repeat(32)}`}
        copied
      />
    ),
  },
  parameters: THREAD_PARAMETERS,
};

export const AnswerWithTable: Story = {
  args: {
    ...THREAD_ARGS,
    messages: [
      question(DUO.id, "Which champions do we play most?"),
      answer({
        content: "Ahri, then Lee Sin.",
        caveats: ["Smite is missing from 3 games"],
        preview: {
          columns: [
            { key: "label", label: "Champion", format: "text" },
            { key: "games", label: "Games", format: "integer" },
            { key: "kda", label: "KDA", format: "decimal" },
          ],
          rows: [
            ["Ahri", 41, 3.42],
            ["Lee Sin", 38, 2.87],
            ["Jinx", 22, 3.05],
            ["Thresh", 17, 3.9],
          ].map(([label, games, kda]) => ({
            label,
            games,
            values: [
              { column: "games", value: games },
              { column: "kda", value: kda },
            ],
          })),
          rowsReturned: 4,
          rowsScanned: 118,
          renderKind: "TABLE",
        },
      }),
    ],
  },
  parameters: THREAD_PARAMETERS,
};

/** Stored before counts were: no chart snapshot, so the table it always had. */
export const OldAnswerWithoutCounts: Story = {
  args: {
    ...THREAD_ARGS,
    messages: [
      question(DUO.id, "Best win rate?"),
      answer({
        content: "Ahri leads.",
        preview: championWinRatePreview({
          rows: [
            championWinRateRow("Ahri", 41, 0.61),
            championWinRateRow("Lee Sin", 38, 0.53),
          ],
          rowsScanned: 79,
          renderKind: "LEADERBOARD",
        }),
      }),
    ],
  },
  parameters: THREAD_PARAMETERS,
};

/** Something Scout prepared, waiting for the reader to start it. */
export const MakingSomething: Story = {
  args: {
    ...THREAD_ARGS,
    messages: [
      question(
        DUO.id,
        "Make a competition for January. Most Ahri wins, ranked only. Post the standings every Sunday.",
      ),
      answer({
        content: "Ready when you are.",
        queryText: "SELECT player, wins FROM matches",
        trace: [
          traceStep({
            toolName: "prepare_competition",
            status: "succeeded",
            rawOutput: {
              kind: "creation_confirmation_required",
              message: "Nothing has been created yet.",
              intent: {
                intentId: MAKING_INTENT_ID,
                kind: "competition",
                guildId: STORY_GUILD_ID,
                expiresAt: MAKING_EXPIRES_AT,
                summary: "Invite-only competition in Rift Study Group.",
              },
            },
          }),
        ],
      }),
    ],
  },
  parameters: {
    ...THREAD_PARAMETERS,
    seedQueries: [seedChats, seedAbilities, seedMaking],
  },
};

export const Failed: Story = {
  args: {
    ...THREAD_ARGS,
    messages: [DUO],
    error: (
      <ExploreErrorBanner
        onDismiss={noop}
        pageError="Scout couldn't finish this answer."
        conversationId={CHAT_ID}
        runId={WORKING.runId}
        retryTargetId={DUO.id}
        executedSteps={2}
        onRetry={noop}
      />
    ),
  },
  parameters: THREAD_PARAMETERS,
};
