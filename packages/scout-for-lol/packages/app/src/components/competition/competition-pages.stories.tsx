import { ChampionIdSchema } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { CompetitionListView } from "#src/components/competition/competition-list-view.tsx";
import { CompetitionView } from "#src/components/competition/competition-view.tsx";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import {
  competition,
  detail,
  GUILD_ID,
  LONG_NAME,
  LONG_TITLE,
  ORGANIZER,
  READ_ONLY,
  seedDetail,
  seedStandings,
  seedViewer,
} from "#src/lib/storybook/competition-seeds.ts";

const noop = () => {
  // Stories have nowhere to go.
};

const DAY = 86_400_000;
const NOW = Date.now();
const day = (offset: number) => new Date(NOW + offset * DAY).toISOString();

const RUNNING = competition(31);
const UPCOMING = [
  competition(32, {
    title: "Most Ahri wins",
    status: "DRAFT",
    startDate: day(3),
    endDate: day(30),
    criteria: {
      type: "MOST_WINS_CHAMPION",
      championId: ChampionIdSchema.parse(103),
      queues: ["ALL"],
    },
  }),
  competition(33, {
    title: "Flex marathon",
    status: "DRAFT",
    startDate: day(20),
    endDate: day(50),
    participantCount: 3,
  }),
];
const FINISHED = [
  competition(34, {
    title: "Fall climb",
    status: "ENDED",
    startDate: day(-90),
    endDate: day(-45),
  }),
  competition(35, {
    title: "Most ranked games",
    status: "ENDED",
    startDate: day(-120),
    endDate: day(-75),
    criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
  }),
  competition(36, { title: "Called off cup", status: "CANCELLED" }),
  competition(37, { title: "Old one", status: "ENDED", endDate: day(-200) }),
];

const LIST_SEEDS = [
  seedViewer(ORGANIZER),
  seedStandings(31),
  seedDetail(detail(RUNNING)),
  seedStandings(34),
  seedStandings(35),
  seedStandings(37),
];

const meta = {
  title: "Competition/Pages",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

function list(
  current: (typeof RUNNING)[],
  finished: (typeof RUNNING)[],
  canCreate: boolean,
) {
  return (
    <CompetitionListView
      guildId={GUILD_ID}
      current={current}
      finished={finished}
      moreCurrent={undefined}
      moreFinished={undefined}
      finishedError={undefined}
      canCreate={canCreate}
    />
  );
}

export const List: Story = {
  parameters: { seedQueries: LIST_SEEDS },
  render: () => list([RUNNING, ...UPCOMING], FINISHED, true),
};

export const ListReadOnly: Story = {
  parameters: {
    seedQueries: [seedViewer(READ_ONLY), ...LIST_SEEDS.slice(1)],
  },
  render: () => list([RUNNING, ...UPCOMING], FINISHED, false),
};

export const ListEmpty: Story = {
  parameters: { seedQueries: [seedViewer(ORGANIZER)] },
  render: () => list([], [], true),
};

export const ListLongNames: Story = {
  parameters: {
    seedQueries: [
      seedViewer(ORGANIZER),
      seedStandings(31, [LONG_NAME, "Northstar", "TidalWren"]),
      seedDetail(detail(RUNNING)),
    ],
  },
  render: () =>
    list(
      [{ ...RUNNING, title: LONG_TITLE }, ...UPCOMING],
      [{ ...competition(34), status: "ENDED", title: LONG_TITLE }],
      true,
    ),
};

export const ListLoading: Story = {
  render: () => <FriendlyPageLoading />,
};

export const ListError: Story = {
  render: () => (
    <FriendlyPageUnavailable
      id="competitions-h"
      title="Competitions"
      lead="Scout could not be reached."
      onRetry={noop}
    />
  ),
};

function one(
  value: ReturnType<typeof detail>,
  seeds = [seedViewer(ORGANIZER), seedStandings(31)],
): Story {
  return {
    parameters: { seedQueries: seeds },
    render: () => <CompetitionView guildId={GUILD_ID} competition={value} />,
  };
}

export const One: Story = one(detail(RUNNING));

export const OneReadOnly: Story = one(detail(RUNNING), [
  seedViewer(READ_ONLY),
  seedStandings(31),
]);

export const OneNoStandings: Story = one(detail(RUNNING, []), [
  seedViewer(ORGANIZER),
  seedStandings(31, []),
]);

export const OneLongNames: Story = one(
  detail({ ...RUNNING, title: LONG_TITLE }, [LONG_NAME, "Northstar"]),
  [seedViewer(ORGANIZER), seedStandings(31, [LONG_NAME, "Northstar"])],
);

export const OneUpcoming: Story = one(
  detail(competition(31, { status: "DRAFT", startDate: day(3) })),
  [seedViewer(ORGANIZER)],
);

export const OneEnded: Story = one(
  detail(competition(31, { status: "ENDED", endDate: day(-2) })),
);

export const OneStandingsLoading: Story = one(detail(RUNNING), [
  seedViewer(ORGANIZER),
]);

const PLACED = ["RiverQuartz", "Northstar", "TidalWren"];
const WAITING = ["Oakheart", "Marrow"];
const ALL_FIVE = [...PLACED, ...WAITING];

export const OneResetInStandings: Story = one(detail(RUNNING), [
  seedViewer(ORGANIZER),
  seedStandings(31, PLACED, { resetNoteFor: "TidalWren" }),
]);

export const OnePlayersWaiting: Story = one(detail(RUNNING, ALL_FIVE), [
  seedViewer(ORGANIZER),
  seedStandings(31, PLACED, { unrecorded: WAITING }),
]);

export const OneNobodyPlaced: Story = one(detail(RUNNING, ALL_FIVE), [
  seedViewer(ORGANIZER),
  seedStandings(31, [], { unrecorded: ALL_FIVE }),
]);

export const OneEndedWithoutRank: Story = one(
  detail(
    competition(31, { status: "ENDED", endDate: day(-2) }),
    ALL_FIVE.slice(0, 4),
  ),
  [
    seedViewer(ORGANIZER),
    seedStandings(31, PLACED, { unrecorded: ["Oakheart"] }),
  ],
);
