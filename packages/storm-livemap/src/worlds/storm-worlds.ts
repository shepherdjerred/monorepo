export type StormWorldGroup =
  | "Survival"
  | "Dimensions"
  | "Creative"
  | "Other Worlds";

export type StormWorldMeta = {
  readonly id: string;
  readonly group: StormWorldGroup;
  readonly label: string;
  /** Plain name, where the label says more or less than that. */
  readonly name?: string;
  readonly description: string;
  readonly order: number;
};

export const STORM_WORLD_GROUPS: readonly StormWorldGroup[] = [
  "Survival",
  "Dimensions",
  "Creative",
  "Other Worlds",
];

const KNOWN_WORLDS: Readonly<Record<string, StormWorldMeta>> = {
  frontier: {
    id: "frontier",
    group: "Survival",
    label: "Frontier",
    description: "Main survival world (2026)",
    order: 10,
  },
  world: {
    id: "world",
    group: "Survival",
    label: "Hearthland (/spawn)",
    name: "Hearthland",
    description: "Spawn & restored 2015 world",
    order: 20,
  },
  map2: {
    id: "map2",
    group: "Survival",
    label: "Farreach",
    description: "Restored 2016 world",
    order: 30,
  },
  skylands: {
    id: "skylands",
    group: "Survival",
    label: "Skylands",
    description: "Floating islands",
    order: 40,
  },
  world_nether: {
    id: "world_nether",
    group: "Dimensions",
    label: "Nether",
    name: "The Nether",
    description: "Survival Nether",
    order: 50,
  },
  world_the_end: {
    id: "world_the_end",
    group: "Dimensions",
    label: "The End",
    description: "Survival End",
    order: 60,
  },
  creative: {
    id: "creative",
    group: "Creative",
    label: "Creative",
    description: "Claimable 2016 plot world",
    order: 70,
  },
};

export type WorldSummaryInput = {
  readonly id: string;
  readonly name: string;
};

export type GroupedStormWorld<T extends WorldSummaryInput> = {
  readonly map: T;
  readonly meta: StormWorldMeta;
};

export type StormWorldSection<T extends WorldSummaryInput> = {
  readonly group: StormWorldGroup;
  readonly worlds: readonly GroupedStormWorld<T>[];
};

export function getStormWorldMeta(
  id: string,
  fallbackName?: string,
): StormWorldMeta {
  const known = KNOWN_WORLDS[id];
  if (known !== undefined) {
    return known;
  }
  return {
    id,
    group: "Other Worlds",
    label:
      fallbackName === undefined || fallbackName === "" ? id : fallbackName,
    description: "World map",
    order: 1000,
  };
}

export function getStormWorldName(id: string, fallbackName?: string): string {
  const meta = getStormWorldMeta(id, fallbackName);
  return meta.name ?? meta.label;
}

export function groupStormWorlds<T extends WorldSummaryInput>(
  maps: readonly T[],
): readonly StormWorldSection<T>[] {
  const buckets = new Map<StormWorldGroup, GroupedStormWorld<T>[]>();
  for (const group of STORM_WORLD_GROUPS) {
    buckets.set(group, []);
  }

  for (const map of maps) {
    const meta = getStormWorldMeta(map.id, map.name);
    const list = buckets.get(meta.group);
    if (list !== undefined) {
      list.push({ map, meta });
    }
  }

  const sections: StormWorldSection<T>[] = [];
  for (const group of STORM_WORLD_GROUPS) {
    const items = buckets.get(group);
    if (items === undefined || items.length === 0) {
      continue;
    }
    items.sort((a, b) => {
      return a.meta.order === b.meta.order
        ? a.meta.label.localeCompare(b.meta.label)
        : a.meta.order - b.meta.order;
    });
    sections.push({ group, worlds: items });
  }
  return sections;
}
