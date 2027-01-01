/** Made-up answers for the Worlds pages. */
import type {
  WorldResponse,
  WorldsResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";

const HOUR = 3_600_000;
const month = { from: "2026-11-25", to: "2026-12-08" };
const week = { from: "2026-12-02", to: "2026-12-08" };
const days = [
  "2026-12-02",
  "2026-12-03",
  "2026-12-04",
  "2026-12-05",
  "2026-12-06",
  "2026-12-07",
  "2026-12-08",
];

const shown = (
  id: WorldsResponse["worlds"][number]["id"],
  played: number,
  tripsIn: number,
  deaths: number,
) => ({ id, activeMs: played * HOUR, tripsIn, deaths });

/**
 * Creative had too few players, so it has no figures at all, and The End's hours
 * go with its own.
 */
export const WORLDS: WorldsResponse = {
  month,
  week,
  worlds: [
    shown("frontier", 620, 184, 41),
    shown("world", 410, 221, 12),
    shown("map2", 150, 48, 22),
    shown("skylands", 64, 37, 9),
    shown("world_nether", 92, 66, 35),
    { id: "world_the_end", activeMs: null, tripsIn: 18, deaths: 7 },
    { id: "creative", activeMs: null, tripsIn: null, deaths: null },
  ],
  travel: {
    trips: 574,
    travellers: 38,
    stargate: 71,
    routes: [
      { from: "world", to: "frontier", trips: 132 },
      { from: "frontier", to: "world", trips: 118 },
      { from: "frontier", to: "world_nether", trips: 54 },
    ],
    ways: [
      { way: "spawn", trips: 160 },
      { way: "home", trips: 133 },
      { way: "stargate", trips: 71 },
      { way: "nether_portal", trips: 66 },
    ],
    daily: days.map((day, index) => ({ day, trips: 60 + 9 * index })),
  },
  blocked: [
    { action: "open_container", count: 46 },
    { action: "break", count: 31 },
  ],
};

export const FRONTIER: WorldResponse = {
  id: "frontier",
  days: { month, week },
  month: { activeMs: 620 * HOUR, players: 29 },
  week: {
    tripsIn: 184,
    tripsOut: 176,
    arrivals: [
      { world: "world", trips: 132 },
      { world: "world_nether", trips: 52 },
    ],
    departures: [
      { world: "world", trips: 118 },
      { world: "world_nether", trips: 58 },
    ],
    deaths: 41,
    causes: [
      { kind: "mob", id: "ZOMBIE", deaths: 19 },
      { kind: "environment", id: "FALL", deaths: 14 },
      { kind: "player", id: "", deaths: 8 },
    ],
    mobs: [
      { mob: "ZOMBIE", kills: 940 },
      { mob: "SKELETON", kills: 610 },
    ],
    teleports: [{ biome: "snowy_plains", count: 22 }],
    givers: [],
    towers: [],
    blocks: { placed: 18_400, broken: 26_100 },
    dragons: null,
    visits: null,
  },
  places: {
    towns: [
      { name: "Sample Hollow", claims: 41 },
      { name: "Example Reach", claims: 17 },
    ],
    camps: 6,
    distances: [
      { from: 0, to: 1000, places: 1 },
      { from: 1000, to: 2500, places: 4 },
      { from: 2500, to: 5000, places: 2 },
      { from: 5000, to: null, places: 1 },
    ],
    newCamps: [{ day: "2026-12-04", camps: 2 }],
    plots: { total: 0, builders: [] },
    plotsCapped: false,
  },
};

export const CREATIVE: WorldResponse = {
  id: "creative",
  days: { month, week },
  month: null,
  week: null,
  places: {
    towns: [],
    camps: 0,
    distances: [],
    newCamps: [],
    plots: { total: 3, builders: [{ name: "SampleBuilder", plots: 2 }] },
    plotsCapped: true,
  },
};

const frontierWeek = FRONTIER.week;
if (frontierWeek === null) throw new Error("The sample week is missing");

export const SKYLANDS: WorldResponse = {
  ...FRONTIER,
  id: "skylands",
  week: {
    ...frontierWeek,
    teleports: [],
    blocks: null,
    towers: [
      { tower: "H", flights: 88 },
      { tower: "I2", flights: 31 },
    ],
  },
  places: { ...CREATIVE.places, plots: { total: 0, builders: [] } },
};

export const COVERAGE = {
  "/api/v1/coverage": {
    body: {
      countedSince: {
        "counter:random_teleports": "2026-12-01T20:00:00Z",
        "counter:blocks": "2026-12-01T20:00:00Z",
        "counter:launch_tower_flights": "2026-12-01T20:00:00Z",
      },
    },
  },
};
