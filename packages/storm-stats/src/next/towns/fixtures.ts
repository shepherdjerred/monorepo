/** Made-up towns for the tests and screenshots. */
import type {
  Settlement,
  TownResponse,
  TownsResponse,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";

const uuid = (n: number) =>
  `70170000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const person = (n: number, name: string) => ({
  uuid: uuid(n),
  name,
  skinHash: null,
});

function settlement(
  n: number,
  name: string,
  claims: number,
  extra: Partial<Settlement> = {},
): Settlement {
  return {
    name,
    kind: "town",
    world: "frontier",
    landMiddle: { x: 100 * n, z: -50 * n },
    owner: person(n, `Sample_${String(n)}`),
    members: 1,
    claims,
    land: [],
    founded: "2026-12-08",
    listedMembers: 1,
    skillPower: 100 * n,
    crystals: 1000 - n,
    ...extra,
  };
}

const exampleton = settlement(1, "Exampleton", 93, {
  land: [
    {
      world: "frontier",
      chunks: [
        { x: 6, z: -3 },
        { x: 7, z: -3 },
      ],
    },
  ],
  members: 7,
  listedMembers: 3,
  skillPower: 3670,
  crystals: 692,
});

/** Player-written names can hold anything. */
export const ODD_NAME = "Sample <b>Harbor</b> & 50%/?#";

export const towns: TownsResponse = {
  towns: [
    exampleton,
    settlement(2, ODD_NAME, 60, { founded: "2026-12-16", members: 2 }),
    settlement(3, "Riverbend", 28, { founded: "2026-12-23", world: "world" }),
    settlement(4, "Northwatch", 24),
    settlement(5, "Lakeside", 12),
    settlement(6, "Stonefield", 9),
    settlement(7, "Meadow", 6),
    settlement(8, "Hollow", 4),
    settlement(9, "Cinder", 2),
    settlement(10, "Quietwater", 1, {
      owner: null,
      listedMembers: 0,
      skillPower: 0,
      crystals: 0,
    }),
    ...Array.from({ length: 17 }, (_, index) =>
      settlement(20 + index, `Camper_${String(index + 1)}`, 3, {
        kind: "camp",
        founded: "2026-12-23",
      }),
    ),
  ],
  plotOwners: [
    { owner: person(1, "Sample_1"), plots: 2, names: ["Garden", "Tower"] },
  ],
  mostVisited: {
    weekStart: "2026-12-21",
    isLastWeek: true,
    towns: [
      { name: "Exampleton", visitors: 14 },
      { name: "Riverbend", visitors: 9 },
      { name: "Northwatch", visitors: 5 },
    ],
  },
};

export const town: TownResponse = {
  town: {
    ...exampleton,
    governorLevel: 2,
    treasury: 450,
    stargates: 1,
    leases: 2,
    roster: [
      { ...person(1, "Sample_1"), skillPower: 2302, crystals: 500 },
      { ...person(41, "Sample_Member_Two"), skillPower: 811, crystals: 150 },
      { ...person(42, "Sample_3"), skillPower: 557, crystals: 42 },
    ],
    skills: [
      { skill: "exploration", levels: 400 },
      { skill: "swords", levels: 338 },
      { skill: "mining", levels: 305 },
      { skill: "woodcutting", levels: 146 },
    ],
    neighbours: [
      { name: "Camper_1", kind: "camp", blocks: 1200 },
      { name: "Riverbend", kind: "town", blocks: 1800 },
      { name: ODD_NAME, kind: "town", blocks: 2100 },
      { name: "Meadow", kind: "town", blocks: 0 },
    ],
    visits: [
      { weekStart: "2026-12-21", visitors: 14 },
      { weekStart: "2026-12-14", visitors: null },
      { weekStart: "2026-12-07", visitors: 6 },
    ],
  },
};
