import type { Database } from "bun:sqlite";
import type { EconomyOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { EconomyFlowSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  addCalendarDays,
  round2,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

type History = EconomyOverviewResponse["history"];
type TradeRow = {
  source: History["sources"][number]["source"];
  material: string;
  direction: string;
  current: number;
  trades: number;
  units: number;
  volume: number;
};

// Ledger reasons can contain player supplied text. Publish only known source
// categories and combine rows before exposing them, including legacy imports.
const SOURCES = new Map([
  ["starting", "starting_balance"],
  ["eco", "administration"],
  ["grant", "administration"],
  ["admin", "administration"],
  ["shop", "shops"],
  ["shops", "shops"],
  ["chest", "shops"],
  ["catalog", "shops"],
  ["town", "towns"],
  ["towns", "towns"],
  ["quest", "quests"],
  ["quests", "quests"],
  ["arena", "arena"],
  ["track", "tracks"],
  ["tracks", "tracks"],
  ["shard", "shards"],
  ["shards", "shards"],
  ["stargate", "stargates"],
  ["skill", "skills"],
  ["skills", "skills"],
  ["seasonal", "seasonal"],
  ["rwf", "minigames"],
  ["snd", "minigames"],
  ["bounty", "bounties"],
]);
export function publicFlows(
  rows: readonly EconomyFlowSnapshot[],
): EconomyFlowSnapshot[] {
  const grouped = new Map<string, EconomyFlowSnapshot>();
  for (const row of rows) {
    const token = row.reason.toLowerCase().split(/[^a-z]/u, 1)[0];
    const reason = SOURCES.get(token ?? "") ?? "other";
    const key = row.day + reason;
    const previous = grouped.get(key);
    const inflows = row.inflows + (previous?.inflows ?? 0);
    const outflows = row.outflows + (previous?.outflows ?? 0);
    grouped.set(key, {
      day: row.day,
      reason,
      inflows,
      outflows,
      net: inflows - outflows,
    });
  }
  return [...grouped.values()];
}

function wealthHistory(db: Database, now: string): History["wealth"] {
  const today = toPacificDay(now);
  const days = db
    .query<
      {
        day: string;
        players: number;
        median: number;
        p90: number;
        topShare: number | null;
      },
      [string, string]
    >(`
    WITH ordered AS (
      SELECT day, crystals,
        ROW_NUMBER() OVER (PARTITION BY day ORDER BY crystals) AS rank,
        COUNT(*) OVER (PARTITION BY day) AS n
      FROM daily_crystal_balances WHERE day BETWEEN ? AND ?
    )
    SELECT day, MAX(n) AS players,
      AVG(CASE WHEN rank BETWEEN (n+1)/2 AND (n+2)/2 THEN crystals END) AS median,
      MAX(CASE WHEN rank = (9*n+9)/10 THEN crystals END) AS p90,
      ROUND(100.0 * SUM(CASE WHEN rank > (9*n)/10 THEN crystals ELSE 0 END)
            / NULLIF(SUM(crystals), 0), 2) AS topShare
    FROM ordered GROUP BY day ORDER BY day DESC
  `)
    .all(addCalendarDays(today, -89), today);
  return days;
}

// Fixed basket at prior-period quantities. A material is comparable only
// within the same shop source and customer buy/sell direction.
function market(rows: readonly TradeRow[]) {
  const prior = new Map<string, TradeRow>();
  const totals = new Map<string, History["sources"][number]>();
  let base = 0;
  let cost = 0;
  let matchedItems = 0;
  const key = (r: TradeRow) => [r.source, r.direction, r.material].join("|");
  for (const row of rows) {
    if (row.current === 0) prior.set(key(row), row);
  }
  for (const row of rows) {
    if (row.current === 0) continue;
    const previous = prior.get(key(row));
    if (previous !== undefined) {
      matchedItems++;
      base += previous.volume;
      cost += (previous.units * row.volume) / row.units;
    }
    const source = totals.get(row.source);
    totals.set(row.source, {
      source: row.source,
      trades: (source?.trades ?? 0) + row.trades,
      volume: (source?.volume ?? 0) + row.volume,
      units: (source?.units ?? 0) + row.units,
    });
  }
  return {
    matchedItems,
    previousItems: prior.size,
    currentItems: rows.length - prior.size,
    priceIndex: base === 0 ? null : round2((100 * cost) / base),
    sources: [...totals.values()].toSorted((a, b) => b.volume - a.volume),
  };
}

export function loadEconomyHistory(db: Database, now: string): History {
  const windowMs = 28 * 86_400_000;
  const currentStart = new Date(Date.parse(now) - windowMs).toISOString();
  const previousStart = new Date(Date.parse(now) - 2 * windowMs).toISOString();
  const coverage = db
    .query<{ tracked_since: string; updated_at: string }, []>(
      "SELECT tracked_since, updated_at FROM stats_collection_coverage WHERE stream = 'trades'",
    )
    .get();
  const rows = db
    .query<TradeRow, [string, string, string]>(`
    SELECT material, source, direction, occurred_at >= ? AS current,
      COUNT(*) AS trades, SUM(quantity) AS units, SUM(price) AS volume
    FROM shop_trades WHERE occurred_at >= ? AND occurred_at < ?
    GROUP BY source, direction, material, current
  `)
    .all(currentStart, previousStart, now);
  return {
    currentStart,
    previousStart,
    tradeStart: coverage?.tracked_since ?? null,
    tradeThrough: coverage?.updated_at ?? null,
    ...market(rows),
    wealth: wealthHistory(db, now),
  };
}
