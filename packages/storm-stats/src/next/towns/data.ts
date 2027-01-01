import { z } from "zod";
import type {
  Settlement,
  SettlementKind,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  WORLD_BUCKETS,
  WORLD_LABELS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** A world's name for players; one the site doesn't know keeps its own. */
export function worldName(world: string): string {
  const known = WORLD_BUCKETS.find((bucket) => bucket === world);
  return known === undefined ? world : WORLD_LABELS[known];
}

export const ShowSchema = z.enum(["towns", "camps", "all"]);
export type Show = z.infer<typeof ShowSchema>;

export const SortSchema = z.enum([
  "land",
  "members",
  "power",
  "crystals",
  "newest",
  "name",
]);
export type Sort = z.infer<typeof SortSchema>;

export type Filters = {
  readonly show: Show;
  /** A world's id, or `all`. */
  readonly world: string;
  readonly sort: Sort;
  /** The other way round: smallest first, or names from Z. */
  readonly reversed: boolean;
};

const DEFAULTS: Filters = {
  show: "towns",
  world: "all",
  sort: "land",
  reversed: false,
};

/** The filters in an address; anything it doesn't say, or says wrongly, is the default. */
export function parseFilters(search: string): Filters {
  const params = new URLSearchParams(search);
  const show = ShowSchema.safeParse(params.get("show"));
  const sort = SortSchema.safeParse(params.get("sort"));
  return {
    show: show.success ? show.data : DEFAULTS.show,
    world: params.get("world") ?? DEFAULTS.world,
    sort: sort.success ? sort.data : DEFAULTS.sort,
    reversed: params.get("order") === "reverse",
  };
}

/** The address of the list with `filters`, keeping other parameters. */
export function filtersAddress(search: string, filters: Filters): string {
  const params = new URLSearchParams(search);
  const set = (key: string, value: string, usual: string) => {
    if (value === usual) params.delete(key);
    else params.set(key, value);
  };
  set("show", filters.show, DEFAULTS.show);
  set("world", filters.world, DEFAULTS.world);
  set("sort", filters.sort, DEFAULTS.sort);
  set("order", filters.reversed ? "reverse" : "", "");
  const query = params.toString();
  return `/towns${query === "" ? "" : `?${query}`}`;
}

const NUMBERS = {
  land: (town: Settlement) => town.claims,
  members: (town: Settlement) => town.members,
  power: (town: Settlement) => town.skillPower,
  crystals: (town: Settlement) => town.crystals,
  newest: (town: Settlement) =>
    town.founded === null ? 0 : Date.parse(town.founded),
} as const;

export function filtered(
  towns: readonly Settlement[],
  { show, world, sort, reversed }: Filters,
): Settlement[] {
  const direction = reversed ? -1 : 1;
  return towns
    .filter(
      (town) =>
        (show === "all" ||
          town.kind === (show === "towns" ? "town" : "camp")) &&
        (world === "all" || town.world === world),
    )
    .toSorted((a, b) =>
      sort === "name"
        ? direction * a.name.localeCompare(b.name)
        : direction * (NUMBERS[sort](b) - NUMBERS[sort](a)) ||
          b.claims - a.claims ||
          a.name.localeCompare(b.name),
    );
}

export type LandShare = {
  readonly key: string;
  readonly label: string;
  readonly claims: number;
  readonly group: "town" | "others" | "camps";
};

const claimsOf = (list: readonly Settlement[]) =>
  list.reduce((total, { claims }) => total + claims, 0);

/** The largest towns one by one, then the other towns, then all camps. */
export function landShares(
  towns: readonly Settlement[],
  named: number,
): LandShare[] {
  const withLand = towns.filter(({ claims }) => claims > 0);
  const ofKind = (kind: SettlementKind) =>
    withLand
      .filter((town) => town.kind === kind)
      .toSorted((a, b) => b.claims - a.claims || a.name.localeCompare(b.name));
  const all = ofKind("town");
  const others = all.slice(named);
  const camps = ofKind("camp");
  // Prefixed, so no town's name can be the key of a group.
  const shares: LandShare[] = all.slice(0, named).map((town) => ({
    key: `town:${town.name}`,
    label: town.name,
    claims: town.claims,
    group: "town",
  }));
  if (others.length > 0)
    shares.push({
      key: "others",
      label: formatCount(others.length, "other town"),
      claims: claimsOf(others),
      group: "others",
    });
  if (camps.length > 0)
    shares.push({
      key: "camps",
      label: formatCount(camps.length, "camp"),
      claims: claimsOf(camps),
      group: "camps",
    });
  return shares;
}

export function memberGroups(towns: readonly Settlement[]) {
  const count = (from: number, to: number) =>
    towns.filter(({ members }) => members >= from && members <= to).length;
  return [
    { key: "one", label: "On their own", value: count(0, 1) },
    { key: "few", label: "2 or 3", value: count(2, 3) },
    { key: "more", label: "4 or more", value: count(4, Infinity) },
  ];
}

const DAY_MS = 86_400_000;

/** The Monday of a calendar day's week, both as `YYYY-MM-DD`. */
function mondayOf(day: string): string {
  const time = Date.parse(`${day}T00:00:00Z`);
  const sinceMonday = (new Date(time).getUTCDay() + 6) % 7;
  return new Date(time - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

/** How many towns and camps were founded in each week that had any. */
export function foundedByWeek(towns: readonly Settlement[]) {
  const weeks = new Map<string, { towns: number; camps: number }>();
  for (const { founded, kind } of towns) {
    if (founded === null) continue;
    const week = mondayOf(founded);
    const counts = weeks.get(week) ?? { towns: 0, camps: 0 };
    counts[kind === "town" ? "towns" : "camps"] += 1;
    weeks.set(week, counts);
  }
  return [...weeks]
    .map(([week, counts]) => ({ week, ...counts }))
    .toSorted((a, b) => a.week.localeCompare(b.week));
}

const ORDINAL_RULES = new Intl.PluralRules("en-US", { type: "ordinal" });
const SUFFIXES: Readonly<Record<string, string>> = {
  one: "st",
  two: "nd",
  few: "rd",
  other: "th",
};

export function ordinal(value: number): string {
  return `${String(value)}${SUFFIXES[ORDINAL_RULES.select(value)] ?? "th"}`;
}

/** A town's place by land among its own kind; equal land shares a place. */
export function landPlace(towns: readonly Settlement[], town: Settlement) {
  const same = towns.filter(({ kind }) => kind === town.kind);
  return {
    place: same.filter(({ claims }) => claims > town.claims).length + 1,
    of: same.length,
  };
}
