/**
 * Turns the daily flows into what the charts draw, for a date range and one
 * source. A category has one name and one colour everywhere.
 */
import { z } from "zod";
import type { ChartColor } from "@shepherdjerred/storm-stats/next/ui/charts/palette.ts";
import type {
  EconomyCategory,
  EconomyFlowsResponse,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";

type Category = { readonly name: string; readonly color: ChartColor };

/** "Travel, plots, other" is shown as one, and opened into these. */
const PartKeySchema = z.enum([
  "teleports",
  "plot-rent",
  "town-fees",
  "locks",
  "misc",
]);
type PartKey = z.infer<typeof PartKeySchema>;

const PARTS = {
  teleports: { name: "Teleports", color: "pink" },
  "plot-rent": { name: "Plot rent", color: "gold" },
  "town-fees": { name: "Town fees", color: "green" },
  locks: { name: "Locks", color: "purple" },
  misc: { name: "Something else", color: "grey" },
} as const satisfies Record<PartKey, Category>;

/** In the order the charts stack and list them. */
const GroupKeySchema = z.enum([
  "gifts",
  "skills",
  "staff",
  "quests",
  "events",
  "shops",
  "arena",
  "snd",
  "tracks",
  "other",
  "rebalance",
]);
type GroupKey = z.infer<typeof GroupKeySchema>;

const GROUPS = {
  gifts: { name: "New player gifts", color: "slate" },
  skills: { name: "Skill milestones", color: "green" },
  staff: { name: "Staff grants", color: "grey" },
  quests: { name: "Quests", color: "gold" },
  events: { name: "Events", color: "red" },
  shops: { name: "Shops", color: "teal" },
  arena: { name: "Mob arena", color: "orange" },
  snd: { name: "Search and Destroy", color: "purple" },
  tracks: { name: "Tracks", color: "blue" },
  other: { name: "Travel, plots, other", color: "pink" },
  rebalance: { name: "Rebalance", color: "grey" },
} as const satisfies Record<GroupKey, Category>;

export type SourceKey = GroupKey | "all";
export type RangeKey = "7" | "14" | "all";

const GROUP_KEYS = GroupKeySchema.options;
const PART_KEYS = PartKeySchema.options;

/** A part belongs to "other"; every other category is its own group. */
function groupOf(category: EconomyCategory): GroupKey {
  return PartKeySchema.safeParse(category).success
    ? "other"
    : GroupKeySchema.parse(category);
}

/** The address's `range`; anything else means the usual 14 days. */
export function parseRange(raw: string | undefined): RangeKey {
  return raw === "7" || raw === "all" ? raw : "14";
}

/** The address's `source`; anything else means everything. */
export function parseSource(raw: string | undefined): SourceKey {
  return GROUP_KEYS.find((key) => key === raw) ?? "all";
}

export const sourceName = (source: SourceKey) =>
  source === "all" ? "Everything" : GROUPS[source].name;

/** The sources with anything on record, and the chosen one. */
export function sourceKeys(
  flows: EconomyFlowsResponse["flows"],
  chosen: SourceKey,
): SourceKey[] {
  const seen = new Set(flows.map((flow) => groupOf(flow.category)));
  return ["all", ...GROUP_KEYS.filter((k) => seen.has(k) || k === chosen)];
}

const DAY_MS = 86_400_000;

function daysBetween(first: string, last: string): string[] {
  const start = Date.parse(`${first}T00:00:00Z`);
  const count = (Date.parse(`${last}T00:00:00Z`) - start) / DAY_MS + 1;
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  );
}

/** The days the range covers, and their flows. */
export function inRange(data: EconomyFlowsResponse, range: RangeKey) {
  if (data.days === null) return { days: [], flows: [] };
  const all = daysBetween(data.days.first, data.days.last);
  const days = range === "all" ? all : all.slice(-Number(range));
  const from = days[0] ?? "";
  return { days, flows: data.flows.filter((flow) => flow.day >= from) };
}

type Flow = EconomyFlowsResponse["flows"][number];

export function totals(flows: readonly Flow[]) {
  return flows.reduce(
    (all, flow) => ({
      earned: all.earned + flow.earned,
      spent: all.spent + flow.spent,
    }),
    { earned: 0, spent: 0 },
  );
}

export const forSource = (flows: readonly Flow[], source: SourceKey) =>
  source === "all"
    ? flows
    : flows.filter((flow) => groupOf(flow.category) === source);

/**
 * One series per category and direction with anything in it. Everything leaves
 * out the rebalance, which is so large that no other day would be readable.
 * "Travel, plots, other" alone is drawn as its parts.
 */
export function columnSeries(
  days: readonly string[],
  flows: readonly Flow[],
  source: SourceKey,
) {
  const shown =
    source === "all"
      ? flows.filter((flow) => flow.category !== "rebalance")
      : forSource(flows, source);
  const entries =
    source === "other"
      ? PART_KEYS.map((key) => ({
          ...PARTS[key],
          has: (flow: Flow) => flow.category === key,
        }))
      : GROUP_KEYS.map((key) => ({
          ...GROUPS[key],
          has: (flow: Flow) => groupOf(flow.category) === key,
        }));
  return (["up", "down"] as const).flatMap((direction) =>
    entries.flatMap(({ name, color, has }) => {
      const side = direction === "up" ? "earned" : "spent";
      const byDay = new Map<string, number>();
      for (const flow of shown)
        if (has(flow) && flow[side] > 0)
          byDay.set(flow.day, (byDay.get(flow.day) ?? 0) + flow[side]);
      if (byDay.size === 0) return [];
      const points = days.map((day) => ({ day, value: byDay.get(day) ?? 0 }));
      return [{ name, color, direction, points }];
    }),
  );
}

const byValue = (a: { value: number }, b: { value: number }) =>
  b.value - a.value;

/** Both sides of the money flow diagram. */
export function flowSides(flows: readonly Flow[]) {
  const amount = (side: "earned" | "spent", has: (flow: Flow) => boolean) =>
    flows.reduce((total, flow) => total + (has(flow) ? flow[side] : 0), 0);
  const sources = GROUP_KEYS.map((key) => ({
    ...GROUPS[key],
    value: amount("earned", (flow) => groupOf(flow.category) === key),
  }));
  const sinks = GROUP_KEYS.map((key) => {
    const sink = {
      ...GROUPS[key],
      value: amount("spent", (flow) => groupOf(flow.category) === key),
    };
    if (key !== "other") return sink;
    const parts = PART_KEYS.map((part) => ({
      ...PARTS[part],
      value: amount("spent", (flow) => flow.category === part),
    }));
    return {
      ...sink,
      parts: parts.filter((part) => part.value > 0).toSorted(byValue),
    };
  });
  return {
    sources: sources.filter((node) => node.value > 0).toSorted(byValue),
    sinks: sinks.filter((node) => node.value > 0).toSorted(byValue),
  };
}
