import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  DUEL_PAGE,
  DuelMomentsSchema,
  DuelSummarySchema,
  type DuelBoard,
  type DuelQuery,
  type DuelSummary,
  type DuelTotals,
} from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { topPlayers } from "#src/server/next/rules/rankings.ts";
import { sinceStatsStart } from "#src/server/next/rules/since-2026.ts";

export function initializeDuelSchema(db: Database) {
  db.run(`
CREATE TABLE IF NOT EXISTS duel_matches (
  match_id TEXT PRIMARY KEY,
  ended_at TEXT NOT NULL,
  pacific_day TEXT NOT NULL,
  summary TEXT NOT NULL,
  moments TEXT NOT NULL,
  breakdown TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS duel_matches_ended ON duel_matches(ended_at DESC);
`);
}

export function duelReads(db: Database) {
  return {
    board: (query: DuelQuery) => queryDuels(db, query),
    moments: (id: string) => queryDuelMoments(db, id),
  };
}

const Hits = z.array(
  z.object({
    uuid: z.string(),
    cells: z.array(z.number()).length(63),
  }),
);
type Player = DuelSummary["players"][number];
type Row = {
  match_id: string;
  pacific_day: string;
  summary: string;
  breakdown: string;
};
const totals = (): DuelTotals => ({ matches: 0, wins: 0, draws: 0, stats: {} });

function counted(stats: DuelTotals, match: DuelSummary, fighters: Player[]) {
  stats.matches++;
  if (match.winner === "draw") stats.draws++;
  else if (fighters.length === 1 && fighters[0]?.team === match.winner)
    stats.wins++;
  for (const player of fighters) {
    for (const [key, value] of Object.entries(player.stats)) {
      const current = Object.hasOwn(stats.stats, key)
        ? (stats.stats[key] ?? 0)
        : 0;
      stats.stats[key] = ["longestHit", "streak"].includes(key)
        ? Math.max(current, value)
        : current + value;
    }
  }
}

function selected(query: DuelQuery, match: DuelSummary) {
  if (query.court !== undefined && match.court !== query.court) return false;
  if (query.format !== undefined && match.format !== query.format) return false;
  if (query.gear !== undefined && match.gear !== query.gear) return false;
  if (query.kit !== undefined && match.kit !== query.kit) return false;
  if (query.player === undefined) return true;
  const player = match.players.find((p) => p.uuid === query.player);
  return (
    player !== undefined &&
    (query.opponent === undefined ||
      match.players.some(
        (p) => p.uuid === query.opponent && p.team !== player.team,
      ))
  );
}

function breakdown(
  groups: Map<string, DuelTotals>,
  name: string,
  match: DuelSummary,
  fighters: Player[],
) {
  const record = groups.get(name) ?? totals();
  counted(record, match, fighters);
  groups.set(name, record);
}

function groupRows(map: Map<string, DuelTotals>) {
  return Array.from(map, ([name, row]) => ({ name, ...row })).toSorted(
    (a, b) => b.matches - a.matches,
  );
}

class DuelReport {
  readonly people = new Map<string, DuelBoard["players"][number]>();
  readonly names = new Map<string, string>();
  readonly kits = new Map<string, DuelTotals>();
  readonly arenas = new Map<string, DuelTotals>();
  readonly weapons = new Map<string, number>();
  readonly heat = new Map<DuelSummary["court"], number[]>();
  readonly days = new Map<string, number>();
  readonly kitOptions = new Set<string>();
  readonly history: DuelBoard["history"] = [];
  matches = 0;
  draws = 0;
  durationMs = 0;

  add(query: DuelQuery, row: Row) {
    const match = DuelSummarySchema.parse(JSON.parse(row.summary));
    for (const p of match.players)
      if (!this.names.has(p.uuid)) this.names.set(p.uuid, p.name);
    this.kitOptions.add(match.kit);
    if (!selected(query, match)) return;
    const offset = (query.page - 1) * DUEL_PAGE;
    if (this.matches >= offset && this.history.length < DUEL_PAGE)
      this.history.push({ id: row.match_id, ...match });
    this.matches++;
    if (match.winner === "draw") this.draws++;
    this.durationMs += match.durationMs;
    this.days.set(row.pacific_day, (this.days.get(row.pacific_day) ?? 0) + 1);
    for (const p of match.players) {
      const record = this.people.get(p.uuid) ?? {
        uuid: p.uuid,
        name: p.name,
        ...totals(),
      };
      counted(record, match, [p]);
      this.people.set(p.uuid, record);
    }
    const fighters = match.players.filter(
      (p) => query.player === undefined || query.player === p.uuid,
    );
    breakdown(this.kits, match.kit, match, fighters);
    breakdown(this.arenas, match.court, match, fighters);
    for (const p of fighters) {
      for (const [key, damage] of Object.entries(p.stats)) {
        if (!key.startsWith("damage_")) continue;
        const name = key.slice("damage_".length);
        this.weapons.set(name, (this.weapons.get(name) ?? 0) + damage);
      }
    }
    this.collectHits(query, match.court, row.breakdown);
  }

  collectHits(query: DuelQuery, court: DuelSummary["court"], json: string) {
    const cells = this.heat.get(court) ?? Array.from({ length: 63 }, () => 0);
    for (const hits of Hits.parse(JSON.parse(json))) {
      if (query.player !== undefined && query.player !== hits.uuid) continue;
      hits.cells.forEach((n, i) => {
        cells[i] = (cells[i] ?? 0) + n;
      });
    }
    this.heat.set(court, cells);
  }
  finish(db: Database): DuelBoard {
    return {
      matches: this.matches,
      draws: this.draws,
      durationMs: this.durationMs,
      players: topPlayers(
        db,
        [...this.people.values()].toSorted((a, b) => b.wins - a.wins),
        this.people.size,
      ),
      kits: groupRows(this.kits),
      arenas: groupRows(this.arenas),
      history: this.history,
      choices: topPlayers(
        db,
        Array.from(this.names, ([uuid, name]) => ({ uuid, name })).toSorted(
          (a, b) => a.name.localeCompare(b.name),
        ),
        this.names.size,
      ),
      kitOptions: [...this.kitOptions].toSorted(),
      days: Array.from(this.days, ([day, matches]) => ({
        day,
        matches,
      })).reverse(),
      weapons: Array.from(this.weapons, ([name, damage]) => ({
        name,
        damage,
      })).toSorted((a, b) => b.damage - a.damage),
      heat: Array.from(this.heat, ([court, cells]) => ({ court, cells })),
    };
  }
}

export function queryDuels(db: Database, query: DuelQuery) {
  const report = new DuelReport();
  const rows = db.query<
    Row,
    [string, string]
  >(`SELECT match_id, pacific_day,summary,breakdown FROM duel_matches
    WHERE ${sinceStatsStart("ended_at")} AND pacific_day BETWEEN ? AND ?
    ORDER BY ended_at DESC,match_id`);
  for (const row of rows.iterate(
    query.from ?? "2026-01-01",
    query.to ?? "9999-12-31",
  ))
    report.add(query, row);
  return report.finish(db);
}

export function queryDuelMoments(db: Database, id: string) {
  const row = db
    .query<{ moments: string }, [string]>(
      `SELECT moments FROM duel_matches WHERE match_id=? AND ${sinceStatsStart("ended_at")}`,
    )
    .get(id);
  return row === null ? null : DuelMomentsSchema.parse(JSON.parse(row.moments));
}
