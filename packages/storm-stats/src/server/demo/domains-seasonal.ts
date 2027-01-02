import type { StargateNetworkSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { SeasonalSnapshot } from "@shepherdjerred/storm-stats/shared/ingest/seasonal-schemas.ts";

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
        id: "winter_vigil",
        title: "Winter Vigil",
        theme: "winter",
        currency: "vigil_embers",
        firstDay: "2026-12-24",
        lastDay: "2027-01-01",
        inGracePeriod: false,
        activities: [
          {
            id: "light_the_vigil",
            name: "Light the Vigil",
            kind: "goal",
            total: 1180,
            target: 1500,
            participants: 14,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 840 },
              { uuid: pick(1).uuid, name: pick(1).name, value: 690 },
              { uuid: pick(2).uuid, name: pick(2).name, value: 520 },
            ],
          },
          {
            id: "advent",
            name: "Advent Doors",
            kind: "doors",
            total: 62,
            target: 9,
            participants: 12,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 7 },
              { uuid: pick(8).uuid, name: pick(8).name, value: 6 },
            ],
          },
          {
            id: "presents",
            name: "Lost Presents",
            kind: "hunt",
            total: 98,
            target: 15,
            participants: 11,
            leaders: [
              { uuid: pick(1).uuid, name: pick(1).name, value: 15 },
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
