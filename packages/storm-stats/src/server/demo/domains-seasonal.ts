import type { StargateNetworkSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { SeasonalSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-seasonal-schemas.ts";

export const DEMO_STARGATE_NETWORKS: readonly StargateNetworkSnapshot[] = [
  {
    name: "central",
    kind: "public",
    ownerName: null,
    townName: null,
    gateCount: 14,
  },
  {
    name: "altaria-express",
    kind: "town",
    ownerName: "Jerred",
    townName: "Altaria",
    gateCount: 6,
  },
  {
    name: "karthil-skyline",
    kind: "town",
    ownerName: "AetherialKite",
    townName: "Karthil",
    gateCount: 5,
  },
  {
    name: "frost-circuit",
    kind: "town",
    ownerName: "ValkyrieFrost",
    townName: "Frost Falls",
    gateCount: 4,
  },
  {
    name: "nether-rail",
    kind: "private",
    ownerName: "NetherNomad",
    townName: null,
    gateCount: 3,
  },
];

type PlayerRef = { readonly uuid: string; readonly name: string };

export function buildDemoSeasonalSnapshot(
  pick: (index: number) => PlayerRef,
): SeasonalSnapshot {
  return {
    timeZone: "America/Los_Angeles",
    activeEvents: [
      {
        id: "winterfest",
        title: "Winterfest",
        theme: "snowfall",
        currency: "snowflakes",
        firstDay: "2026-12-01",
        lastDay: "2026-12-31",
        inGracePeriod: false,
        activities: [
          {
            id: "snowball-drive",
            name: "Snowball Drive",
            kind: "goal",
            total: 3650,
            target: 5000,
            participants: 14,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 840 },
              { uuid: pick(1).uuid, name: pick(1).name, value: 690 },
              { uuid: pick(2).uuid, name: pick(2).name, value: 520 },
            ],
          },
          {
            id: "advent-doors",
            name: "Advent Calendar",
            kind: "doors",
            total: 162,
            target: 24,
            participants: 12,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 21 },
              { uuid: pick(8).uuid, name: pick(8).name, value: 19 },
            ],
          },
          {
            id: "present-hunt",
            name: "Present Hunt",
            kind: "hunt",
            total: 98,
            target: 12,
            participants: 11,
            leaders: [
              { uuid: pick(1).uuid, name: pick(1).name, value: 12 },
              { uuid: pick(6).uuid, name: pick(6).name, value: 10 },
            ],
          },
        ],
      },
    ],
    upcomingEvents: [
      {
        id: "spring-bloom",
        title: "Spring Bloom",
        firstDay: "2027-03-20",
        lastDay: "2027-04-05",
      },
    ],
  };
}
