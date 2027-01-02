import { describe, expect, test } from "vitest";
import {
  MATCH_LAKE_COLUMNS,
  PREMATCH_LAKE_COLUMNS,
  type DuckDbColumnType,
} from "#src/model/reports/lake-columns.ts";
import {
  MATCH_TEAM_BAN_LAKE_COLUMNS,
  MATCH_TEAM_LAKE_COLUMNS,
} from "#src/model/reports/match-team-lake-columns.ts";
import {
  TIMELINE_EVENT_LAKE_COLUMNS,
  TIMELINE_PARTICIPANT_FRAME_LAKE_COLUMNS,
} from "#src/model/reports/timeline-lake-columns.ts";
import {
  scoutQlSourceCatalog,
  scoutQlSourceCatalogs,
} from "#src/model/scoutql/catalog/catalog-columns.ts";
import type { ScoutQlColumnType } from "#src/model/scoutql/catalog/catalog-column-types.ts";

// ── Catalog drift ────────────────────────────────────────────────────────────
// The catalogs are the language's whole vocabulary, and the engine resolves the
// same names against the lake schema. A physical column that exists in one and
// not the other is a query that passes analysis and then fails to bind, so the
// two are pinned against each other here.

const LAKE_TYPE: Record<DuckDbColumnType, ScoutQlColumnType> = {
  VARCHAR: "varchar",
  INTEGER: "integer",
  BIGINT: "bigint",
  DOUBLE: "double",
  BOOLEAN: "boolean",
  TIMESTAMP: "timestamp",
};

const LAKE_MAPS: Record<string, Record<string, DuckDbColumnType>> = {
  match_participants: MATCH_LAKE_COLUMNS,
  competition_match_participants: MATCH_LAKE_COLUMNS,
  player_groups: MATCH_LAKE_COLUMNS,
  prematch_participants: PREMATCH_LAKE_COLUMNS,
  match_teams: MATCH_TEAM_LAKE_COLUMNS,
  match_team_bans: MATCH_TEAM_BAN_LAKE_COLUMNS,
  timeline_frames: TIMELINE_PARTICIPANT_FRAME_LAKE_COLUMNS,
  timeline_events: TIMELINE_EVENT_LAKE_COLUMNS,
};

describe("physical catalog columns come from the lake schema", () => {
  for (const catalog of scoutQlSourceCatalogs()) {
    const lake = LAKE_MAPS[catalog.id];
    if (lake === undefined) {
      continue;
    }
    test(`${catalog.id}: every physical column exists in the lake map with the same type`, () => {
      for (const column of catalog.columns.values()) {
        if (column.virtual) {
          continue;
        }
        const lakeType = lake[column.name];
        expect(lakeType, `${catalog.id}.${column.name}`).toBeDefined();
        if (lakeType !== undefined) {
          expect(column.type, `${catalog.id}.${column.name}`).toBe(
            LAKE_TYPE[lakeType],
          );
        }
      }
    });
  }

  test("the time column of each history source is a real timestamp column", () => {
    for (const catalog of scoutQlSourceCatalogs()) {
      if (catalog.timeColumn === null) {
        continue;
      }
      const column = catalog.columns.get(catalog.timeColumn);
      expect(column?.type, catalog.id).toBe("timestamp");
    }
  });

  test("internal plumbing columns are not exposed", () => {
    for (const catalog of scoutQlSourceCatalogs()) {
      expect(catalog.columns.has("month"), catalog.id).toBe(false);
      expect(catalog.columns.has("dedupe_key"), catalog.id).toBe(false);
    }
  });

  test("participant_kind and coverage are ordinary match columns", () => {
    for (const id of ["match_participants", "competition_match_participants"]) {
      const catalog = scoutQlSourceCatalog(id);
      expect(catalog?.columns.get("participant_kind")?.type, id).toBe(
        "varchar",
      );
      expect(catalog?.columns.get("coverage")?.type, id).toBe("varchar");
    }
    // Who a member is has no answer for a group row; coverage is per game.
    const groups = scoutQlSourceCatalog("player_groups");
    expect(groups?.columns.has("participant_kind")).toBe(false);
    expect(groups?.columns.has("coverage")).toBe(true);
  });

  test("loadout and champion ids carry their matching asset kinds", () => {
    const catalog = scoutQlSourceCatalog("match_participants");
    expect(catalog?.columns.get("champion_id")?.asset).toBe("champion");
    expect(catalog?.columns.get("item0")?.asset).toBe("item");
    expect(catalog?.columns.get("item6")?.asset).toBe("item");
    expect(catalog?.columns.get("summoner1_id")?.asset).toBe("spell");
    expect(catalog?.columns.get("perk0")?.asset).toBe("rune");
    expect(catalog?.columns.get("perk_primary_style")?.asset).toBe("rune_tree");
  });
});

describe("virtual dimensions match what the engine can compute", () => {
  // These mirror MATCH_VIRTUAL_COLUMNS / PREMATCH_VIRTUAL_COLUMNS and the
  // grouping arms in the backend's expr-sql.ts / group-sql.ts. Exposing a
  // dimension the engine has no arm for is a compile-time failure at run time.
  test("match sources expose exactly the match dimensions", () => {
    const catalog = scoutQlSourceCatalog("match_participants");
    const virtuals = [...(catalog?.columns.values() ?? [])]
      .filter((column) => column.virtual)
      .map((column) => column.name);
    expect(virtuals).toEqual([
      "player",
      // 'tracked' or 'crawl', added per union branch (column-map.ts
      // PROVENANCE_COLUMN); 'crawl' only in a global query.
      "provenance",
      "champion",
      "patch",
      "mode",
      "outcome",
      "surrender_state",
      "arena_placement",
      "map",
      // Loadout names from the bundled catalogs (column-map.ts
      // LOADOUT_NAME_COLUMNS); joined only when a query names one.
      "keystone",
      "primary_tree",
      "secondary_tree",
      "summoner1",
      "summoner2",
      "spells",
      "items",
      "core_items",
      "boots",
      // Looked up from the participant's team row (column-map.ts
      // TEAM_LOOKUP_COLUMNS); joined only when a query names one.
      "team_champion_kills",
      "kill_participation",
      // Looked up from Scout's rank records by match and account.
      "lp_change",
      // Read from the player's whole recorded history.
      "win_streak",
      "is_personal_best_kills",
    ]);
  });

  test("prematch exposes only the dimensions its rows can support", () => {
    const catalog = scoutQlSourceCatalog("prematch_participants");
    const virtuals = [...(catalog?.columns.values() ?? [])]
      .filter((column) => column.virtual)
      .map((column) => column.name);
    expect(virtuals).toEqual(["player", "champion", "map"]);
    expect(catalog?.columns.get("champion")?.asset).toBe("champion");
  });

  test("named loadout dimensions carry asset kinds", () => {
    const catalog = scoutQlSourceCatalog("match_participants");
    expect(catalog?.columns.get("keystone")?.asset).toBe("rune");
    expect(catalog?.columns.get("primary_tree")?.asset).toBe("rune_tree");
    expect(catalog?.columns.get("summoner1")?.asset).toBe("spell");
    expect(catalog?.columns.get("items")?.asset).toBeUndefined();
    expect(catalog?.columns.get("spells")?.asset).toBeUndefined();
  });
});

describe("source rules", () => {
  test("rank sources are the snapshot sources and carry three columns", () => {
    for (const id of ["rank_current", "competition_rank"]) {
      const catalog = scoutQlSourceCatalog(id);
      expect(catalog?.timeColumn, id).toBeNull();
      const names = [...(catalog?.columns.keys() ?? [])].filter(
        (name) => name !== "competition_id",
      );
      expect(names, id).toEqual(["player", "score", "rank"]);
    }
  });

  test("only the competition sources require a competition id", () => {
    const requiring = scoutQlSourceCatalogs()
      .filter((catalog) => catalog.requiresCompetitionId)
      .map((catalog) => catalog.id);
    expect(requiring).toEqual([
      "competition_match_participants",
      "competition_rank",
    ]);
  });

  test("only player_groups uses group(…)", () => {
    const grouped = scoutQlSourceCatalogs()
      .filter((catalog) => catalog.groupCall)
      .map((catalog) => catalog.id);
    expect(grouped).toEqual(["player_groups"]);
  });

  test("player_groups filters game-level columns and aggregates member counters", () => {
    const catalog = scoutQlSourceCatalog("player_groups");
    expect(catalog?.columns.get("win")?.contexts).toEqual({
      select: true,
      where: true,
      groupBy: false,
    });
    expect(catalog?.columns.get("kills")?.contexts).toEqual({
      select: true,
      where: false,
      groupBy: false,
    });
    // Per-member identity has no answer for a group row.
    expect(catalog?.columns.has("champion_id")).toBe(false);
    expect(catalog?.columns.has("puuid")).toBe(false);
  });

  test("duration columns are marked as durations", () => {
    const catalog = scoutQlSourceCatalog("match_participants");
    for (const name of [
      "game_duration_seconds",
      "time_played",
      "total_time_spent_dead",
      "longest_time_spent_living",
      "time_ccing_others",
    ]) {
      expect(catalog?.columns.get(name)?.displayKind, name).toBe("duration");
    }
  });

  test("an unknown source name resolves to nothing", () => {
    expect(scoutQlSourceCatalog("matches")).toBeUndefined();
  });
});
