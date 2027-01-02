import type { Database } from "bun:sqlite";
import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { TownSummarySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { RECORDS_BEGAN_AT } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import {
  STATS_START_AT,
  STATS_START_DAY,
} from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { loadTownsDirectory } from "@shepherdjerred/storm-stats/server/queries/economy.ts";
import { daysAgo } from "@shepherdjerred/storm-stats/server/queries/overview/days.ts";
import { playerLookup } from "@shepherdjerred/storm-stats/server/queries/overview/people.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { Backdrop } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import { WorldIdSchema } from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import type { HighlightSource } from "./candidate.ts";

const NEW_FOR_DAYS = 14;

/** Towns with land, which none kept from older maps has. Most land first. */
function townsWithLand(db: Database): TownSummarySnapshot[] {
  return loadTownsDirectory(db)
    .filter(({ kind, claims }) => kind === "town" && claims > 0)
    .toSorted((a, b) => b.claims - a.claims || a.name.localeCompare(b.name));
}

function ownerOf(db: Database, town: TownSummarySnapshot) {
  if (town.ownerName === null) return null;
  const row = db
    .query<{ uuid: string }, [string]>(
      "SELECT uuid FROM players WHERE name_lower = ?",
    )
    .get(town.ownerName.toLowerCase());
  return row === null ? null : playerLookup(db)(row.uuid);
}

function townBackdrop(town: TownSummarySnapshot): Backdrop {
  const world = WorldIdSchema.safeParse(town.homeWorld);
  return {
    kind: "town",
    name: town.name,
    world: world.success ? world.data : null,
  };
}

const townHref = (name: string) => `/towns/${encodeURIComponent(name)}`;

export const newTownHighlight: HighlightSource = (db, now) => {
  const recent = daysAgo(now, NEW_FOR_DAYS);
  const since = recent > RECORDS_BEGAN_AT ? recent : RECORDS_BEGAN_AT;
  const town = townsWithLand(db)
    .filter(({ createdAt }) => createdAt !== null && createdAt >= since)
    .toSorted((a, b) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    )[0];
  const createdAt = town?.createdAt ?? null;
  if (town === undefined || createdAt === null) return null;
  const day = toPacificDay(createdAt);
  const owner = ownerOf(db, town);
  // The owner is whoever leads it now, who may not have founded it.
  const led = owner === null ? "" : ` and led by ${owner.name}`;
  return {
    kind: "newTown",
    day,
    highlight: {
      id: `new town ${town.name}`,
      title: `${town.name} is a new town`,
      text: `Founded on ${formatCalendarDayLabel(day)}${led}. It holds ${formatCount(town.claims, "chunk")}.`,
      href: townHref(town.name),
      action: "Visit the town page",
      player: owner,
      item: null,
      backdrop: townBackdrop(town),
    },
  };
};

export const biggestTownHighlight: HighlightSource = (db) => {
  const [town, runnerUp] = townsWithLand(db);
  // With no other town, or a tie, "biggest" says nothing.
  if (town === undefined || runnerUp === undefined) return null;
  if (town.claims === runnerUp.claims) return null;
  return {
    kind: "biggestTown",
    day:
      town.createdAt !== null && town.createdAt >= STATS_START_AT
        ? toPacificDay(town.createdAt)
        : STATS_START_DAY,
    highlight: {
      id: `biggest town ${town.name}`,
      title: `${town.name} is the biggest town`,
      text: `It holds ${formatCount(town.claims, "chunk")}. ${runnerUp.name} is next with ${String(runnerUp.claims)}.`,
      href: townHref(town.name),
      action: "Visit the town page",
      player: ownerOf(db, town),
      item: null,
      backdrop: townBackdrop(town),
    },
  };
};
