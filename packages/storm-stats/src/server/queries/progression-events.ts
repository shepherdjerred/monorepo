import type { Database } from "bun:sqlite";
import type { ProgressionOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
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
    .query<
      {
        event_id: string;
        occurred_at: string;
        player_uuid: string;
        player_name: string;
        item_material: string;
        from_tier: number;
        to_tier: number;
        outcome: string;
        shards_spent: number;
      },
      []
    >(
      `SELECT event_id, occurred_at, player_uuid, player_name,
              item_material, from_tier, to_tier, outcome, shards_spent
       FROM shard_events
       ORDER BY to_tier DESC, occurred_at DESC
       LIMIT 40`,
    )
    .all();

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

  return {
    totalShardUpgrades: kpiRow?.upgrades ?? 0,
    stormVForged: kpiRow?.storm_v ?? 0,
    shardHallOfFame: hallRows.map((r) => ({
      eventId: r.event_id,
      occurredAt: r.occurred_at,
      playerUuid: r.player_uuid,
      playerName: r.player_name,
      itemMaterial: r.item_material,
      fromTier: r.from_tier,
      toTier: r.to_tier,
      outcome: parseShardOutcome(r.outcome),
      shardsSpent: r.shards_spent,
    })),
    shardTierCounts: tierRows,
  };
}

export function queryRecentAdvancements(db: Database): AdvancementFeedItem[] {
  const rows = db
    .query<
      {
        event_id: string;
        occurred_at: string;
        player_uuid: string;
        player_name: string;
        advancement_key: string;
        namespace: string;
        tab: string;
        title: string;
      },
      []
    >(
      `SELECT event_id, occurred_at, player_uuid, player_name,
              advancement_key, namespace, tab, title
       FROM advancement_events
       ORDER BY occurred_at DESC
       LIMIT 40`,
    )
    .all();

  return rows.map((r) => ({
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    advancementKey: r.advancement_key,
    namespace: parseAdvancementNamespace(r.namespace),
    tab: parseAdvancementTab(r.tab),
    title: r.title,
  }));
}
