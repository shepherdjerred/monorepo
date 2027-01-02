import type { Database } from "bun:sqlite";
import type { DetailEvent } from "@shepherdjerred/storm-stats/shared/ingest-details.ts";
import {
  excluded,
  observe,
  type DetailStream,
} from "@shepherdjerred/storm-stats/server/ingest/insights.ts";
import { recordDaily } from "./daily.ts";
import { applyPlayerReset, wasReset } from "./player-reset.ts";
import { storeItemRecipes } from "./item-recipes.ts";
import { applyRwfKills } from "./rwf-kills.ts";

type EventOf<T extends DetailEvent["type"]> = Extract<DetailEvent, { type: T }>;

/**
 * Starts replacing a complete set. False when a newer one is already stored, so
 * a delayed event can't bring back what was removed.
 */
function replaces(db: Database, stream: DetailStream, at: string): boolean {
  const stored = db
    .query<{ updated_at: string }, [string]>(
      "SELECT updated_at FROM stats_collection_coverage WHERE stream = ?",
    )
    .get(stream);
  if (stored !== null && stored.updated_at >= at) {
    return false;
  }
  observe(db, stream, at);
  return true;
}

function applyTownDetails(db: Database, event: EventOf<"town_details">): void {
  if (!replaces(db, "towns", event.occurredAt)) {
    return;
  }
  if (event.joinsSince !== null) {
    observe(db, "town_joins", event.joinsSince, event.occurredAt);
  }
  db.run(
    `DELETE FROM town_details; DELETE FROM town_members; DELETE FROM town_land;
     DELETE FROM nations; DELETE FROM nation_towns;`,
  );
  const addTown = db.query(
    "INSERT INTO town_details (town_id, name, kind, claim_limit) VALUES (?, ?, ?, ?)",
  );
  const addMember = db.query(
    "INSERT INTO town_members (player_uuid, player_name, town_id, role) VALUES (?, ?, ?, ?)",
  );
  const addLand = db.query(
    "INSERT INTO town_land (town_id, world, chunks_json) VALUES (?, ?, ?)",
  );
  for (const town of event.towns) {
    addTown.run(town.townId, town.name, town.kind, town.claimLimit ?? null);
    for (const member of town.members) {
      if (!wasReset(db, member.playerUuid, event.occurredAt)) {
        addMember.run(
          member.playerUuid,
          member.playerName,
          town.townId,
          member.role,
        );
      }
    }
    for (const land of town.land) {
      addLand.run(town.townId, land.world, JSON.stringify(land.chunks));
    }
  }
  const addNation = db.query(
    "INSERT INTO nations (nation_id, name, lead_town_id) VALUES (?, ?, ?)",
  );
  const addNationTown = db.query(
    "INSERT INTO nation_towns (town_id, nation_id) VALUES (?, ?)",
  );
  for (const nation of event.nations) {
    addNation.run(nation.nationId, nation.name, nation.leadTownId);
    for (const townId of nation.townIds) {
      addNationTown.run(townId, nation.nationId);
    }
  }
}

function applyTownDays(db: Database, event: EventOf<"town_days">): void {
  observe(db, "town_claims", event.occurredAt);
  // Scalar MAX is null when either side is, so a null count must not win.
  const upsert = db.query(
    `INSERT INTO town_days (town_id, day, claims, joins) VALUES (?, ?, ?, ?)
     ON CONFLICT(town_id, day) DO UPDATE SET
       claims = MAX(claims, excluded.claims),
       joins = COALESCE(MAX(joins, excluded.joins), joins, excluded.joins)`,
  );
  for (const row of event.days) {
    upsert.run(row.townId, row.day, row.claims, row.joins);
  }
}

function applySpecializations(
  db: Database,
  event: EventOf<"player_specializations">,
): void {
  observe(db, "specializations", event.occurredAt);
  const newer = db.query(
    "SELECT 1 FROM player_specializations WHERE player_uuid = ? AND captured_at > ?",
  );
  const clear = db.query(
    "DELETE FROM player_specializations WHERE player_uuid = ?",
  );
  const add = db.query(
    `INSERT INTO player_specializations (player_uuid, skill, tier1, tier2, captured_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const player of event.players) {
    if (
      excluded(player.playerUuid) ||
      wasReset(db, player.playerUuid, event.occurredAt) ||
      newer.get(player.playerUuid, event.occurredAt) !== null
    ) {
      continue;
    }
    clear.run(player.playerUuid);
    for (const choice of player.skills) {
      add.run(
        player.playerUuid,
        choice.skill,
        choice.tier1,
        choice.tier2,
        event.occurredAt,
      );
    }
  }
}

function applyTrackPromotions(
  db: Database,
  event: EventOf<"track_promotions">,
): void {
  const add = db.query(
    `INSERT INTO track_promotions (ledger_id, player_uuid, track, level, price, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(ledger_id) DO NOTHING`,
  );
  for (const row of event.promotions) {
    // A read during a reset can still hold old promotions, so go by their own time.
    if (excluded(row.playerUuid) || wasReset(db, row.playerUuid, row.at)) {
      continue;
    }
    add.run(
      row.ledgerId,
      row.playerUuid,
      row.track,
      row.level,
      row.price,
      row.at,
    );
    // The ledger is complete, so history begins at its first promotion.
    observe(db, "track_promotions", row.at, event.occurredAt);
  }
}

function applyShopListings(
  db: Database,
  event: EventOf<"shop_listings">,
): void {
  if (!replaces(db, "shop_listings", event.occurredAt)) {
    return;
  }
  db.run("DELETE FROM shop_listings");
  const add = db.query(
    `INSERT INTO shop_listings (
      shop_id, owner_kind, owner_uuid, owner_name, material, special,
      quantity, buy_price, sell_price, stock
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const shop of event.listings) {
    if (
      shop.ownerUuid !== null &&
      wasReset(db, shop.ownerUuid, event.occurredAt)
    ) {
      continue;
    }
    add.run(
      shop.shopId,
      shop.ownerKind,
      shop.ownerUuid,
      shop.ownerName,
      shop.material,
      shop.special ? 1 : 0,
      shop.quantity,
      shop.buyPrice,
      shop.sellPrice,
      shop.stock,
    );
  }
}

function applySeasonalCalendar(
  db: Database,
  event: EventOf<"seasonal_calendar">,
): void {
  if (!replaces(db, "seasonal_calendar", event.occurredAt)) {
    return;
  }
  db.run("DELETE FROM seasonal_calendar");
  const add = db.query(
    `INSERT INTO seasonal_calendar (
      event_id, title, theme, currency, first_day, last_day, activities_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { event: seasonal, activities } of event.events) {
    add.run(
      seasonal.id,
      seasonal.title,
      seasonal.theme,
      seasonal.currency,
      seasonal.firstDay,
      seasonal.lastDay,
      JSON.stringify(activities),
    );
  }
}

/**
 * The first complete result is kept as it was. The game describes a past event
 * with its current settings, so a later copy could rename it or move its goals.
 */
function applySeasonalResult(
  db: Database,
  event: EventOf<"seasonal_result">,
): void {
  const { event: seasonal, year } = event;
  const saved = db
    .query(
      `INSERT INTO seasonal_results (
        event_id, year, captured_at, title, theme, currency,
        first_day, last_day, complete, participants
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id, year) DO UPDATE SET
        captured_at = excluded.captured_at, title = excluded.title,
        theme = excluded.theme, currency = excluded.currency,
        first_day = excluded.first_day, last_day = excluded.last_day,
        complete = excluded.complete, participants = excluded.participants
      WHERE complete = 0 AND excluded.captured_at > captured_at`,
    )
    .run(
      seasonal.id,
      year,
      event.occurredAt,
      seasonal.title,
      seasonal.theme,
      seasonal.currency,
      seasonal.firstDay,
      seasonal.lastDay,
      event.complete ? 1 : 0,
      event.participants,
    );
  if (saved.changes === 0) {
    return;
  }
  observe(db, "seasonal_results", event.occurredAt);
  for (const table of ["seasonal_result_activities", "seasonal_standings"]) {
    db.query(`DELETE FROM ${table} WHERE event_id = ? AND year = ?`).run(
      seasonal.id,
      year,
    );
  }
  const addActivity = db.query(
    `INSERT INTO seasonal_result_activities (
      event_id, year, activity_id, name, kind, total, target, participants,
      milestones_json, prized_places
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const addStanding = db.query(
    `INSERT INTO seasonal_standings (
      event_id, year, activity_id, player_uuid, player_name, value
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const activity of event.activities) {
    addActivity.run(
      seasonal.id,
      year,
      activity.id,
      activity.name,
      activity.kind,
      activity.total,
      activity.target,
      activity.participants,
      JSON.stringify(activity.milestones),
      activity.prizedPlaces,
    );
    for (const leader of activity.leaders) {
      if (
        !excluded(leader.uuid) &&
        !wasReset(db, leader.uuid, event.occurredAt)
      ) {
        addStanding.run(
          seasonal.id,
          year,
          activity.id,
          leader.uuid,
          leader.name,
          leader.value,
        );
      }
    }
  }
}

function applyTownVisits(db: Database, event: EventOf<"town_visits">): void {
  observe(db, "town_visits", event.trackedSince, event.occurredAt);
  const upsert = db.query(
    `INSERT INTO town_visits (town_id, week_start, visitors) VALUES (?, ?, ?)
     ON CONFLICT(town_id, week_start) DO UPDATE SET
       visitors = MAX(visitors, excluded.visitors)`,
  );
  for (const { townId, visitors } of event.towns) {
    upsert.run(townId, event.weekStart, visitors);
  }
}

function applySharedPlayOptIns(
  db: Database,
  event: EventOf<"shared_play_optins">,
): void {
  if (!replaces(db, "shared_play", event.occurredAt)) {
    return;
  }
  db.run("DELETE FROM shared_play_optins");
  const add = db.query(
    "INSERT OR IGNORE INTO shared_play_optins (player_uuid) VALUES (?)",
  );
  for (const playerUuid of event.playerUuids) {
    if (!excluded(playerUuid) && !wasReset(db, playerUuid, event.occurredAt)) {
      add.run(playerUuid);
    }
  }
}

function applyItemRecipes(db: Database, event: EventOf<"item_recipes">): void {
  if (replaces(db, "item_recipes", event.occurredAt)) {
    storeItemRecipes(db, event);
  }
}

export function applyDetailEvent(db: Database, event: DetailEvent): void {
  switch (event.type) {
    case "player_reset":
      applyPlayerReset(db, event.playerUuid, event.occurredAt);
      break;
    case "town_details":
      applyTownDetails(db, event);
      break;
    case "town_days":
      applyTownDays(db, event);
      break;
    case "player_specializations":
      applySpecializations(db, event);
      break;
    case "track_promotions":
      applyTrackPromotions(db, event);
      break;
    case "player_mining":
      for (const { playerUuid, capturedAt, mined } of event.players) {
        recordDaily(db, "daily_mining", {
          playerUuid,
          capturedAt,
          values: mined,
        });
      }
      break;
    case "shop_listings":
      applyShopListings(db, event);
      break;
    case "seasonal_calendar":
      applySeasonalCalendar(db, event);
      break;
    case "seasonal_result":
      applySeasonalResult(db, event);
      break;
    case "town_visits":
      applyTownVisits(db, event);
      break;
    case "shared_play_optins":
      applySharedPlayOptIns(db, event);
      break;
    case "rwf_kills":
      applyRwfKills(db, event);
      break;
    case "item_recipes":
      applyItemRecipes(db, event);
      break;
  }
}
