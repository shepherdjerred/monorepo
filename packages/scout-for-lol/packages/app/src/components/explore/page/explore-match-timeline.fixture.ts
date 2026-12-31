import type { RiotMatchId } from "@scout-for-lol/data";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import type { ReviewEvent, ReviewFrame } from "#src/lib/player/match-review.ts";

const MINUTE = 60_000;
const MINUTES = 28;

/** Where each player stands at a minute: lanes first, then the middle. */
const START = [
  [1800, 11_800],
  [3600, 7600],
  [6400, 6600],
  [10_400, 1900],
  [9800, 1500],
  [3000, 13_000],
  [11_200, 7400],
  [8300, 8500],
  [13_000, 4300],
  [12_600, 3700],
] as const;

function frame(index: number, minute: number): ReviewFrame {
  const [x, y] = START[index] ?? [7500, 7500];
  const share = minute / MINUTES;
  // Red leads early, blue pulls ahead from the middle of the game.
  const swing = index < 5 ? minute * minute * 1.1 : minute * 14;
  return {
    participant_id: index + 1,
    frame_timestamp_ms: minute * MINUTE,
    total_gold: Math.round(500 + minute * 330 + index * 40 + swing),
    xp: minute * 480 + index * 25,
    position_x: Math.round(x + (7500 - x) * share * 0.6),
    position_y: Math.round(y + (7500 - y) * share * 0.6),
    minions_killed: minute * 7,
    jungle_minions_killed: index % 5 === 1 ? minute * 5 : 0,
    level: Math.min(18, 1 + Math.floor(minute * 0.6)),
  };
}

function event(
  minute: number,
  overrides: Partial<ReviewEvent> & Pick<ReviewEvent, "type">,
): ReviewEvent {
  return {
    id: `event-${minute.toString()}`,
    timestampMs: minute * MINUTE + 12_000,
    killerId: null,
    victimId: null,
    teamId: null,
    killerTeamId: null,
    winningTeamId: null,
    monster: null,
    monsterSubtype: null,
    building: null,
    tower: null,
    lane: null,
    participantIds: [],
    ...overrides,
  };
}

const TIMELINE = {
  coverage: {
    coverage_state: "complete" as const,
    data_version: "2",
    frame_interval_ms: MINUTE,
    frame_count: 10 * (MINUTES + 1),
    event_count: 6,
    participant_count: 10,
    first_frame_timestamp_ms: 0,
    last_frame_timestamp_ms: MINUTES * MINUTE,
  },
  frames: Array.from({ length: MINUTES + 1 }, (_, minute) =>
    START.map((_position, index) => frame(index, minute)),
  ).flat(),
  events: [
    event(4, { type: "CHAMPION_KILL", killerId: 8, victimId: 3 }),
    event(9, {
      type: "ELITE_MONSTER_KILL",
      killerId: 2,
      monster: "DRAGON",
      monsterSubtype: "FIRE_DRAGON",
    }),
    event(14, {
      type: "BUILDING_KILL",
      killerId: 4,
      building: "TOWER_BUILDING",
      tower: "OUTER_TURRET",
      lane: "BOT_LANE",
    }),
    event(19, { type: "CHAMPION_KILL", killerId: 3, victimId: 8 }),
    event(24, {
      type: "ELITE_MONSTER_KILL",
      killerId: 2,
      monster: "BARON_NASHOR",
    }),
    event(28, { type: "GAME_END", winningTeamId: 100 }),
  ],
};

/** A synthetic timeline for the game in `explore-match.fixture.ts`. */
export function seedMatchTimeline(matchId: RiotMatchId): StorySeed {
  return (trpc, queryClient) => {
    queryClient.setQueryData(
      trpc.exploreMatch.reviewTimeline.queryOptions({ matchId }).queryKey,
      TIMELINE,
    );
  };
}
