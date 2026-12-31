import type { ScoutRank } from "@scout-for-lol/design-system/assets";

/**
 * The made-up server the homepage pictures Scout with. Nothing here is a real
 * person or a real game. Northstar stands for the reader.
 */

export type ExampleEvent = {
  name: string;
  /** The rest of the sentence after the name. */
  did: string;
  when: string;
  /** The champion the event is about, shown in place of the person's initial. */
  champion?: string;
};

export const EXAMPLE_LATELY: readonly ExampleEvent[] = [
  {
    name: "Marrow",
    did: "won as Thresh, 3/4/18",
    when: "Just now",
    champion: "Thresh",
  },
  { name: "Oakheart", did: "is on a 6-game win streak", when: "1 hour ago" },
  {
    name: "Quillon",
    did: "got a pentakill as Yasuo",
    when: "3 hours ago",
    champion: "Yasuo",
  },
  { name: "TidalWren", did: "reached Platinum I", when: "Yesterday" },
];

/** The ranks on the example ladder; the homepage builds a small crest for each. */
export type ExampleRank = Extract<ScoutRank, "Emerald" | "Platinum" | "Gold">;

export type ExampleStanding = {
  name: string;
  rank: ExampleRank;
  division: string;
  you?: boolean;
};

export const EXAMPLE_LADDER: readonly ExampleStanding[] = [
  { name: "RiverQuartz", rank: "Emerald", division: "I" },
  { name: "Northstar", rank: "Emerald", division: "II", you: true },
  { name: "TidalWren", rank: "Platinum", division: "I" },
  { name: "Marrow", rank: "Gold", division: "I" },
];

export type ExampleDuo = {
  names: string;
  winRate: number;
  you?: boolean;
};

export const EXAMPLE_DUOS: readonly ExampleDuo[] = [
  { names: "Northstar and RiverQuartz", winRate: 67, you: true },
  { names: "Oakheart and TidalWren", winRate: 61 },
  { names: "Vesper and Quillon", winRate: 54 },
];

export const EXAMPLE_CLIMB = {
  heading: "This week’s climb",
  fact: "RiverQuartz leads by 41 LP.",
} as const;

/** Whose trails are in the hero's sky. */
export const EXAMPLE_SKY = [
  { id: "northstar", value: 30, you: true },
  { id: "riverquartz", value: 31 },
  { id: "tidalwren", value: 14 },
];

/** The champions shown on the homepage, by page slug. */
export const HOME_CHAMPION_SLUGS = [
  "ahri",
  "jinx",
  "yasuo",
  "thresh",
  "lux",
  "viego",
] as const;

/** The choices pictured on the getting-started page. */
export const EXAMPLE_SERVERS = ["Rift Study Group", "Book Club"] as const;
export const EXAMPLE_FRIENDS = [
  "RiverQuartz",
  "TidalWren",
  "Oakheart",
] as const;
export const EXAMPLE_CHANNELS = ["#match-reports", "#general"] as const;
