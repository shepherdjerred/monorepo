import type { Database } from "bun:sqlite";
import type {
  IngestEvent,
  PlayerGameplaySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  isAnalyticsExcludedUuid,
  isCitizensNpcUuid,
  isMonitorBotUuid,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { wasReset } from "@shepherdjerred/storm-stats/server/details/player-reset.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";

/** Streams filled by `server/details`. */
export type DetailStream =
  | "towns"
  | "town_claims"
  | "town_joins"
  | "skill_levels"
  | "specializations"
  | "track_promotions"
  | "mining"
  | "shop_listings"
  | "seasonal_calendar"
  | "seasonal_results"
  | "survival_runs"
  | "town_visits"
  | "shared_play"
  | "rwf_kills"
  | "item_recipes";

type Snapshot = Extract<IngestEvent, { type: "insights_snapshot" }>;

export function ensureInsightSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS stats_collection_coverage (
      stream TEXT PRIMARY KEY,
      tracked_since TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS feature_events (
      event_id TEXT PRIMARY KEY,
      player_uuid TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      feature TEXT NOT NULL,
      action TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feature_events_time ON feature_events(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_feature_events_player ON feature_events(player_uuid, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_feature_events_action ON feature_events(feature, action, occurred_at);
    CREATE TABLE IF NOT EXISTS friendships (
      player_low TEXT NOT NULL,
      player_high TEXT NOT NULL,
      since TEXT NOT NULL,
      PRIMARY KEY (player_low, player_high),
      CHECK (player_low < player_high)
    );
    CREATE INDEX IF NOT EXISTS idx_friendships_high ON friendships(player_high);
    CREATE TABLE IF NOT EXISTS shop_trades (
      trade_id INTEGER PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      source TEXT NOT NULL,
      direction TEXT NOT NULL,
      material TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      price INTEGER NOT NULL CHECK (price > 0),
      shop_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_shop_trades_time ON shop_trades(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_shop_trades_material ON shop_trades(material, occurred_at);
    CREATE TABLE IF NOT EXISTS daily_crystal_balances (
      player_uuid TEXT NOT NULL,
      day TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      crystals INTEGER NOT NULL,
      PRIMARY KEY (player_uuid, day)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_crystals_day ON daily_crystal_balances(day);
  `);
}

export function excluded(uuid: string | null): boolean {
  return isCitizensNpcUuid(uuid) || isAnalyticsExcludedUuid(uuid);
}

export function observe(
  db: Database,
  stream:
    | "features"
    | "friends"
    | "trades"
    | "balances"
    | DetailStream
    | `counter:${string}`,
  since: string,
  through = since,
): void {
  db.query(
    `INSERT INTO stats_collection_coverage (stream, tracked_since, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(stream) DO UPDATE SET
       tracked_since = MIN(tracked_since, excluded.tracked_since),
       updated_at = MAX(updated_at, excluded.updated_at)`,
  ).run(stream, since, through);
}

// Keep the last observation for each Pacific day, including delayed snapshots.
// Missing days are unknown, never an inferred zero balance.
export function applyCrystalBalance(
  db: Database,
  snap: PlayerGameplaySnapshot,
): void {
  if (excluded(snap.playerUuid)) {
    return;
  }
  db.query(
    `INSERT INTO daily_crystal_balances (player_uuid, day, captured_at, crystals)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(player_uuid, day) DO UPDATE SET
       captured_at = excluded.captured_at, crystals = excluded.crystals
     WHERE excluded.captured_at > captured_at`,
  ).run(
    snap.playerUuid,
    toPacificDay(snap.capturedAt),
    snap.capturedAt,
    snap.crystals,
  );
  observe(db, "balances", snap.capturedAt);
}

export function applyFeatureAction(
  db: Database,
  event: Extract<IngestEvent, { type: "feature_action" }>,
): void {
  if (excluded(event.playerUuid)) {
    return;
  }
  db.query(
    `INSERT INTO feature_events (event_id, player_uuid, occurred_at, feature, action)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING`,
  ).run(
    event.eventId,
    event.playerUuid,
    event.occurredAt,
    event.feature,
    event.action,
  );
  observe(db, "features", event.occurredAt);
}

function replaceFriendships(db: Database, event: Snapshot): void {
  if (event.friendships === null) {
    return;
  }
  const previous = db
    .query<{ updated_at: string }, []>(
      "SELECT updated_at FROM stats_collection_coverage WHERE stream = 'friends'",
    )
    .get();
  if (previous !== null && previous.updated_at >= event.occurredAt) {
    return;
  }
  // Atomic within the batch. Never keep a removed pair or retain a history
  // of friendship changes. A delayed snapshot cannot resurrect a removal.
  db.run("DELETE FROM friendships");
  const insertPair = db.query(
    "INSERT INTO friendships (player_low, player_high, since) VALUES (?, ?, ?)",
  );
  for (const pair of event.friendships) {
    // An owner may read their own friends. Public aggregates separately
    // exclude the owner in addition to these non-human identities.
    if (
      !isCitizensNpcUuid(pair.playerLow) &&
      !isCitizensNpcUuid(pair.playerHigh) &&
      !isMonitorBotUuid(pair.playerLow) &&
      !isMonitorBotUuid(pair.playerHigh) &&
      !wasReset(db, pair.playerLow, event.occurredAt) &&
      !wasReset(db, pair.playerHigh, event.occurredAt)
    ) {
      insertPair.run(pair.playerLow, pair.playerHigh, pair.since);
    }
  }
  observe(db, "friends", event.occurredAt);
}

export function applyInsightsSnapshot(db: Database, event: Snapshot): void {
  observe(db, "features", event.occurredAt);
  replaceFriendships(db, event);
  if (event.trades === null) {
    return;
  }
  // Identity is used only to filter synthetic activity. The journal contains
  // settled crystal trades with their total price, never names or counterparties.
  // The game sends trades again to add their shop, so a repeat only fills that in.
  const insertTrade = db.query(
    `INSERT INTO shop_trades
     (trade_id, occurred_at, source, direction, material, quantity, price, shop_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trade_id) DO UPDATE SET shop_id = excluded.shop_id
     WHERE excluded.shop_id IS NOT NULL`,
  );
  for (const trade of event.trades) {
    if (excluded(trade.customerUuid) || excluded(trade.ownerUuid)) {
      continue;
    }
    insertTrade.run(
      trade.tradeId,
      trade.occurredAt,
      trade.source,
      trade.direction,
      trade.material,
      trade.quantity,
      trade.price,
      trade.shopId ?? null,
    );
    observe(db, "trades", trade.occurredAt);
  }
  // During initial backfill we only know about trades through the last page.
  if (!event.moreTrades) {
    observe(db, "trades", event.occurredAt);
  }
}
