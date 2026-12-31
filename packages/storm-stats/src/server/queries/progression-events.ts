import type { Database } from "bun:sqlite";
import type { PlayerVanillaStatsRow } from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { hasPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { type SkinHashLookup, loadSkinHashLookup } from "./skin-hashes.ts";
import type {
  ProgressionOverviewResponse,
  VanillaLeaderEntry,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  AdvancementNamespaceSchema,
  AdvancementTabSchema,
  ShardOutcomeSchema,
  type AdvancementNamespace,
  type AdvancementTab,
  type ShardOutcome,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  AdvancementFeedItem,
  ShardUpgradeFeedItem,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";

export function parseAdvancementNamespace(raw: string): AdvancementNamespace {
  const parsed = AdvancementNamespaceSchema.safeParse(raw);
  return parsed.success ? parsed.data : "thestorm";
}

export function parseAdvancementTab(raw: string): AdvancementTab {
  const parsed = AdvancementTabSchema.safeParse(raw);
  return parsed.success ? parsed.data : "vanilla";
}

export function parseShardOutcome(raw: string): ShardOutcome {
  const parsed = ShardOutcomeSchema.safeParse(raw);
  return parsed.success ? parsed.data : "failed";
}

export type ShardEventRow = {
  readonly event_id: string;
  readonly occurred_at: string;
  readonly player_uuid: string;
  readonly player_name: string;
  readonly item_material: string;
  readonly from_tier: number;
  readonly to_tier: number;
  readonly outcome: string;
  readonly shards_spent: number;
};

export type AdvancementEventRow = {
  readonly event_id: string;
  readonly occurred_at: string;
  readonly player_uuid: string;
  readonly player_name: string;
  readonly advancement_key: string;
  readonly namespace: string;
  readonly tab: string;
  readonly title: string;
};

export const SHARD_EVENT_COLUMNS =
  "event_id, occurred_at, player_uuid, player_name, item_material, from_tier, to_tier, outcome, shards_spent";
export const ADVANCEMENT_EVENT_COLUMNS =
  "event_id, occurred_at, player_uuid, player_name, advancement_key, namespace, tab, title";

export function toShardUpgradeFeedItem(
  r: ShardEventRow,
  skinHashOf: SkinHashLookup,
): ShardUpgradeFeedItem {
  return {
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    skinHash: skinHashOf(r.player_uuid),
    itemMaterial: r.item_material,
    fromTier: r.from_tier,
    toTier: r.to_tier,
    outcome: parseShardOutcome(r.outcome),
    shardsSpent: r.shards_spent,
  };
}

export function toAdvancementFeedItem(
  r: AdvancementEventRow,
  skinHashOf: SkinHashLookup,
): AdvancementFeedItem {
  return {
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    skinHash: skinHashOf(r.player_uuid),
    advancementKey: r.advancement_key,
    namespace: parseAdvancementNamespace(r.namespace),
    tab: parseAdvancementTab(r.tab),
    title: r.title,
  };
}

export function queryShardAnalytics(db: Database): {
  readonly totalShardUpgrades: number;
  readonly stormVForged: number;
  readonly shardHallOfFame: ShardUpgradeFeedItem[];
  readonly shardTierCounts: ProgressionOverviewResponse["shardTierCounts"];
} {
  const kpiRow = db
    .query<{ upgrades: number; storm_v: number }, []>(
      `SELECT
         SUM(CASE WHEN outcome = 'upgraded' THEN 1 ELSE 0 END) AS upgrades,
         SUM(CASE WHEN outcome = 'upgraded' AND to_tier >= 5 THEN 1 ELSE 0 END) AS storm_v
       FROM shard_events`,
    )
    .get();

  const hallRows = db
    .query<ShardEventRow, []>(
      `SELECT ${SHARD_EVENT_COLUMNS}
       FROM shard_events
       ORDER BY to_tier DESC, occurred_at DESC`,
    )
    .all()
    .filter((row) => hasPlayerName(row.player_name))
    .slice(0, 40);

  const tierRows = db
    .query<
      {
        tier: number;
        upgraded: number;
        failed: number;
        shattered: number;
      },
      []
    >(
      `SELECT to_tier AS tier,
              SUM(CASE WHEN outcome = 'upgraded' THEN 1 ELSE 0 END) AS upgraded,
              SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN outcome = 'shattered' THEN 1 ELSE 0 END) AS shattered
       FROM shard_events
       GROUP BY to_tier
       ORDER BY to_tier ASC`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  return {
    totalShardUpgrades: kpiRow?.upgrades ?? 0,
    stormVForged: kpiRow?.storm_v ?? 0,
    shardHallOfFame: hallRows.map((r) => toShardUpgradeFeedItem(r, skinHashOf)),
    shardTierCounts: tierRows,
  };
}

export function queryRecentAdvancements(db: Database): AdvancementFeedItem[] {
  const rows = db
    .query<AdvancementEventRow, []>(
      `SELECT ${ADVANCEMENT_EVENT_COLUMNS}
       FROM advancement_events
       ORDER BY occurred_at DESC
       LIMIT 40`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  return rows.map((r) => toAdvancementFeedItem(r, skinHashOf));
}

export function topVanillaEntries(
  rows: readonly {
    readonly uuid: string;
    readonly name: string;
    readonly row: PlayerVanillaStatsRow;
  }[],
  selector: (row: PlayerVanillaStatsRow) => number,
  skinHashOf: SkinHashLookup,
): VanillaLeaderEntry[] {
  return rows
    .map((entry) => ({
      uuid: entry.uuid,
      name: entry.name,
      skinHash: skinHashOf(entry.uuid),
      value: selector(entry.row),
    }))
    .filter((entry) => entry.value > 0 && hasPlayerName(entry.name))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, 15);
}
