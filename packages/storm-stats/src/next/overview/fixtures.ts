/** Made-up answers for the Overview's browser test. */
import type {
  OverviewEventResponse,
  OverviewFirstsResponse,
  OverviewLatelyResponse,
  OverviewLeadersResponse,
  OverviewNowResponse,
  OverviewPlayer,
  OverviewSpotlightResponse,
  OverviewWeekResponse,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import type { HighlightsResponse } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";

const player = (n: number, name: string): OverviewPlayer => ({
  uuid: `57040000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  name,
  skinHash: null,
});

const alex = player(1, "Sample_Alex");
const robin = player(2, "Sample_Robin");
const casey = player(3, "Sample_Casey");

export const now: OverviewNowResponse = {
  online: [
    {
      ...alex,
      away: false,
      pingMs: 42,
      minutes: 126,
    },
    {
      ...robin,
      away: true,
      pingMs: null,
      minutes: 2,
    },
  ],
  maxPlayers: 20,
  status: "smooth",
  peak: { players: 12, day: "2026-12-29" },
  players: 214,
  recordsBegan: "2026-11-25",
};

export const week: OverviewWeekResponse = {
  players: 86,
  newPlayers: 31,
  hours: 420,
};

const leaders = [
  { ...alex, value: 15 },
  { ...robin, value: 12 },
  { ...casey, value: 7 },
];

export const event: OverviewEventResponse = {
  events: [
    {
      id: "sample-winter",
      title: "Sample Winter Festival",
      lastDay: "2027-01-01",
      activities: [
        {
          id: "lights",
          name: "Light the Lamps",
          kind: "goal",
          total: 1620,
          target: 1500,
          participants: 11,
          leaders: leaders.map((leader, index) => ({
            ...leader,
            value: 900 - index * 310,
          })),
        },
        {
          id: "hunt",
          name: "Lost Parcels",
          kind: "hunt",
          total: 40,
          target: 15,
          participants: 9,
          leaders,
        },
        {
          id: "doors",
          name: "Calendar Doors",
          kind: "doors",
          total: 30,
          target: 15,
          participants: 6,
          leaders,
        },
      ],
    },
  ],
  next: {
    title: "Sample Frost",
    firstDay: "2027-01-15",
    lastDay: "2027-01-21",
  },
};

export const spotlight: OverviewSpotlightResponse = {
  perks: [
    { track: "governor", players: 9, topLevel: 3 },
    { track: "spellcaster", players: 5, topLevel: 1 },
    { track: "mechanic", players: 2, topLevel: 3 },
  ],
  towns: [
    { name: "Sampleton", claims: 93, members: 1, owner: alex },
    { name: "Example Hollow", claims: 86, members: 7, owner: robin },
    { name: "Mockbridge", claims: 28, members: 1, owner: null },
  ],
  economy: {
    earned: 21_400,
    spent: 9800,
    fromEvents: 3600,
    fromQuests: 2900,
  },
};

export const firsts: OverviewFirstsResponse = {
  firsts: [
    {
      kind: "shard",
      tier: 4,
      item: "netherite_helmet",
      day: "2026-12-26",
      player: alex,
    },
    {
      kind: "arena",
      arena: "colosseum",
      day: "2026-12-23",
      others: 3,
      player: robin,
    },
  ],
  openTier: 5,
};

export const leaderBoards: OverviewLeadersResponse = {
  playtime: leaders.map((leader, index) => ({
    ...leader,
    value: 160 - index * 20,
  })),
  advancements: leaders.map((leader, index) => ({
    ...leader,
    value: 140 - index * 30,
  })),
  mobs: leaders.map((leader, index) => ({
    ...leader,
    value: 14_000 - index * 4000,
  })),
};

export const lately: OverviewLatelyResponse = {
  items: [
    {
      id: "a",
      day: "2026-12-30",
      player: alex,
      kind: "shard",
      material: "NETHERITE_SWORD",
      tier: 4,
    },
    {
      id: "b",
      day: "2026-12-29",
      player: robin,
      kind: "founded",
      name: "Sampleton",
      home: "town",
    },
    {
      id: "c",
      day: "2026-12-27",
      player: casey,
      kind: "arena",
      arena: "colosseum",
      others: 2,
    },
    {
      id: "d",
      day: "2026-12-26",
      player: casey,
      kind: "advancement",
      title: "Sample Explorer",
    },
  ],
};

export const highlights: HighlightsResponse = {
  highlights: [
    {
      id: "event",
      title: "Sample Winter Festival is on until Jan 1",
      text: "Join in: Light the Lamps, Lost Parcels, and Calendar Doors. Light the Lamps has reached its goal of 1,500.",
      href: "/events",
      action: "See the event",
      backdrop: { kind: "season" },
      player: null,
      item: null,
    },
    {
      id: "forge",
      title: "Sample_Alex forged a tier IV netherite sword",
      text: "On Dec 26. Tier IV or better has been forged 2 times.",
      href: "/adventure#shards",
      action: "Storm Shards",
      backdrop: { kind: "world", world: "world_nether", fromAbove: false },
      player: alex,
      item: "netherite_sword",
    },
    {
      id: "town",
      title: "Sampleton is the biggest town",
      text: "It holds 93 chunks. Example Hollow is next with 86.",
      href: "/towns/Sampleton",
      action: "Visit the town page",
      backdrop: { kind: "town", name: "Exampleton", world: "frontier" },
      player: robin,
      item: null,
    },
  ],
};
