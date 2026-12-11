import type { Database } from "bun:sqlite";
import {
  STORM_SKILLS,
  STORM_TRACKS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  ProgressionOverviewResponse,
  VanillaLeaderEntry,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { ADVANCEMENT_TABS } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  queryRecentAdvancements,
  queryShardAnalytics,
} from "./progression-events.ts";
import {
  parseNumberRecordJson,
  type PlayerGameplayRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import type {
  PlayerProgressionRow,
  PlayerVanillaStatsRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { loadSkinHashLookup, type SkinHashLookup } from "./skin-hashes.ts";
import { round2 } from "@shepherdjerred/storm-stats/server/time.ts";

type NamedProgression = {
  readonly uuid: string;
  readonly name: string;
  readonly row: PlayerProgressionRow;
};

type NamedVanilla = {
  readonly uuid: string;
  readonly name: string;
  readonly row: PlayerVanillaStatsRow;
};

function buildAdvancementTabSummary(
  progs: readonly NamedProgression[],
): ProgressionOverviewResponse["advancementTabSummary"] {
  const byTab = new Map<string, { players: number; total: number }>();
  for (const tab of ADVANCEMENT_TABS) {
    byTab.set(tab, { players: 0, total: 0 });
  }
  for (const entry of progs) {
    const map = parseNumberRecordJson(entry.row.advancements_by_tab_json);
    for (const [tab, count] of Object.entries(map)) {
      if (count <= 0) {
        continue;
      }
      const cur = byTab.get(tab) ?? { players: 0, total: 0 };
      cur.players += 1;
      cur.total += count;
      byTab.set(tab, cur);
    }
  }
  return [...byTab.entries()].map(([tab, agg]) => ({
    tab,
    playersWithProgress: agg.players,
    avgUnlocked: agg.players > 0 ? round2(agg.total / agg.players) : 0,
    totalUnlocked: agg.total,
  }));
}

function buildSkillsByCategory(
  gameplayRows: readonly PlayerGameplayRow[],
  progByUuid: ReadonlyMap<string, PlayerProgressionRow>,
  skinHashOf: SkinHashLookup,
): ProgressionOverviewResponse["skillsByCategory"] {
  const result: ProgressionOverviewResponse["skillsByCategory"] = {};
  for (const skill of STORM_SKILLS) {
    result[skill] = [];
  }
  for (const g of gameplayRows) {
    const skills = parseNumberRecordJson(g.skills_json);
    const prog = progByUuid.get(g.player_uuid);
    const skillXp =
      prog === undefined ? {} : parseNumberRecordJson(prog.skill_xp_json);
    for (const skill of STORM_SKILLS) {
      const level = skills[skill] ?? 0;
      const xp = skillXp[skill] ?? 0;
      if (level > 0 || xp > 0) {
        result[skill]?.push({
          uuid: g.player_uuid,
          name: g.player_name,
          skinHash: skinHashOf(g.player_uuid),
          level,
          xp,
        });
      }
    }
  }
  for (const skill of STORM_SKILLS) {
    const list = result[skill];
    if (list !== undefined) {
      list.sort(
        (a, b) =>
          b.level - a.level || b.xp - a.xp || a.name.localeCompare(b.name),
      );
      result[skill] = list.slice(0, 15);
    }
  }
  return result;
}

function buildTrackAnalytics(
  gameplayRows: readonly PlayerGameplayRow[],
  progByUuid: ReadonlyMap<string, PlayerProgressionRow>,
  skinHashOf: SkinHashLookup,
): {
  readonly trackDistribution: ProgressionOverviewResponse["trackDistribution"];
  readonly trackMasters: ProgressionOverviewResponse["trackMasters"];
} {
  const dist = new Map<
    string,
    { players: number; tierVCount: number; primaryCount: number }
  >();
  for (const track of STORM_TRACKS) {
    dist.set(track, { players: 0, tierVCount: 0, primaryCount: 0 });
  }
  const masters: ProgressionOverviewResponse["trackMasters"] = [];

  for (const g of gameplayRows) {
    const tracks = parseNumberRecordJson(g.tracks_json);
    const primaryTrack = progByUuid.get(g.player_uuid)?.primary_track ?? null;
    let totalTrackLevels = 0;

    for (const [track, level] of Object.entries(tracks)) {
      totalTrackLevels += level;
      if (level > 0) {
        const entry = dist.get(track) ?? {
          players: 0,
          tierVCount: 0,
          primaryCount: 0,
        };
        entry.players += 1;
        if (level >= 5) {
          entry.tierVCount += 1;
        }
        dist.set(track, entry);
      }
    }
    if (primaryTrack !== null) {
      const entry = dist.get(primaryTrack) ?? {
        players: 0,
        tierVCount: 0,
        primaryCount: 0,
      };
      entry.primaryCount += 1;
      dist.set(primaryTrack, entry);
    }
    if (totalTrackLevels > 0) {
      masters.push({
        uuid: g.player_uuid,
        name: g.player_name,
        skinHash: skinHashOf(g.player_uuid),
        primaryTrack,
        totalTrackLevels,
        tracks,
      });
    }
  }

  masters.sort(
    (a, b) =>
      b.totalTrackLevels - a.totalTrackLevels || a.name.localeCompare(b.name),
  );

  return {
    trackDistribution: [...dist.entries()].map(([track, agg]) => ({
      track,
      ...agg,
    })),
    trackMasters: masters.slice(0, 20),
  };
}

function buildTopSpells(
  progs: readonly NamedProgression[],
): ProgressionOverviewResponse["topSpells"] {
  const spellMap = new Map<string, { totalCasts: number; casters: number }>();
  for (const entry of progs) {
    const breakdown = parseNumberRecordJson(
      entry.row.spell_cast_breakdown_json,
    );
    for (const [spell, casts] of Object.entries(breakdown)) {
      if (casts <= 0) {
        continue;
      }
      const cur = spellMap.get(spell) ?? { totalCasts: 0, casters: 0 };
      cur.totalCasts += casts;
      cur.casters += 1;
      spellMap.set(spell, cur);
    }
  }
  return [...spellMap.entries()]
    .map(([spell, agg]) => ({
      spell,
      totalCasts: agg.totalCasts,
      uniqueCasters: agg.casters,
    }))
    .sort(
      (a, b) => b.totalCasts - a.totalCasts || a.spell.localeCompare(b.spell),
    )
    .slice(0, 32);
}

function topVanillaEntries(
  rows: readonly NamedVanilla[],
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
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, 15);
}

export function queryProgressionOverview(
  db: Database,
  nowIso: string,
): ProgressionOverviewResponse {
  const skinHashOf = loadSkinHashLookup(db);
  const nameRows = db
    .query<{ uuid: string; name: string }, []>("SELECT uuid, name FROM players")
    .all();
  const nameByUuid = new Map(nameRows.map((r) => [r.uuid, r.name]));

  const gameplayRows = db
    .query<PlayerGameplayRow, []>("SELECT * FROM player_gameplay")
    .all();
  const gameplayByUuid = new Map(gameplayRows.map((r) => [r.player_uuid, r]));

  const progRows = db
    .query<PlayerProgressionRow, []>("SELECT * FROM player_progression")
    .all();
  const progByUuid = new Map(progRows.map((r) => [r.player_uuid, r]));
  const namedProgs: NamedProgression[] = progRows.map((row) => ({
    uuid: row.player_uuid,
    name:
      nameByUuid.get(row.player_uuid) ??
      gameplayByUuid.get(row.player_uuid)?.player_name ??
      UNKNOWN_PLAYER_NAME,
    row,
  }));

  const vanillaRows = db
    .query<PlayerVanillaStatsRow, []>("SELECT * FROM player_vanilla_stats")
    .all();
  const namedVanilla: NamedVanilla[] = vanillaRows.map((row) => ({
    uuid: row.player_uuid,
    name:
      nameByUuid.get(row.player_uuid) ??
      gameplayByUuid.get(row.player_uuid)?.player_name ??
      UNKNOWN_PLAYER_NAME,
    row,
  }));

  const advSumFromProgs = namedProgs.reduce(
    (sum, p) =>
      sum + p.row.advancements_storm_count + p.row.advancements_vanilla_count,
    0,
  );
  const advEventsCount =
    db
      .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM advancement_events")
      .get()?.c ?? 0;

  const shard = queryShardAnalytics(db);
  const { trackDistribution, trackMasters } = buildTrackAnalytics(
    gameplayRows,
    progByUuid,
    skinHashOf,
  );

  const advancementLeaders = namedProgs
    .map((p) => ({
      uuid: p.uuid,
      name: p.name,
      skinHash: skinHashOf(p.uuid),
      stormCount: p.row.advancements_storm_count,
      vanillaCount: p.row.advancements_vanilla_count,
      totalCount:
        p.row.advancements_storm_count + p.row.advancements_vanilla_count,
    }))
    .filter((p) => p.totalCount > 0)
    .sort(
      (a, b) =>
        b.totalCount - a.totalCount ||
        b.stormCount - a.stormCount ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 25);

  const topSpellcasters = namedProgs
    .filter((p) => p.row.spell_casts_total > 0)
    .map((p) => ({
      uuid: p.uuid,
      name: p.name,
      skinHash: skinHashOf(p.uuid),
      spellCastsTotal: p.row.spell_casts_total,
      spellsUnlocked: p.row.spells_unlocked,
      spellFociCount: p.row.spell_foci_count,
    }))
    .sort(
      (a, b) =>
        b.spellCastsTotal - a.spellCastsTotal ||
        b.spellsUnlocked - a.spellsUnlocked ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 20);

  const questLeaders = gameplayRows
    .map((g) => {
      const prog = progByUuid.get(g.player_uuid);
      return {
        uuid: g.player_uuid,
        name: g.player_name,
        skinHash: skinHashOf(g.player_uuid),
        questsCompleted: g.quests_completed,
        questPoints: prog?.quest_points ?? 0,
        collectionsCount: prog?.quest_collections ?? 0,
        dailyBounties: prog?.daily_bounties_completed ?? 0,
        weeklyBounties: prog?.weekly_bounties_completed ?? 0,
      };
    })
    .filter((q) => q.questsCompleted > 0 || q.questPoints > 0)
    .sort(
      (a, b) =>
        b.questPoints - a.questPoints ||
        b.questsCompleted - a.questsCompleted ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 20);

  return {
    generatedAt: nowIso,
    kpis: {
      totalAdvancementsUnlocked: Math.max(advSumFromProgs, advEventsCount),
      totalShardUpgrades: shard.totalShardUpgrades,
      stormVForged: shard.stormVForged,
      totalSpellCasts: namedProgs.reduce(
        (sum, p) => sum + p.row.spell_casts_total,
        0,
      ),
      totalQuestPoints: namedProgs.reduce(
        (sum, p) => sum + p.row.quest_points,
        0,
      ),
      totalBlocksMined: namedVanilla.reduce(
        (sum, v) => sum + v.row.blocks_mined,
        0,
      ),
    },
    advancementTabSummary: buildAdvancementTabSummary(namedProgs),
    advancementLeaders,
    recentAdvancements: queryRecentAdvancements(db),
    skillsByCategory: buildSkillsByCategory(
      gameplayRows,
      progByUuid,
      skinHashOf,
    ),
    trackDistribution,
    trackMasters,
    shardHallOfFame: shard.shardHallOfFame,
    shardTierCounts: shard.shardTierCounts,
    topSpells: buildTopSpells(namedProgs),
    topSpellcasters,
    questLeaders,
    vanillaLeaders: {
      blocksMined: topVanillaEntries(
        namedVanilla,
        (r) => r.blocks_mined,
        skinHashOf,
      ),
      oresMined: topVanillaEntries(
        namedVanilla,
        (r) => r.ores_mined,
        skinHashOf,
      ),
      elytraKm: topVanillaEntries(
        namedVanilla,
        (r) => round2(r.distance_elytra_cm / 100_000),
        skinHashOf,
      ),
      fishCaught: topVanillaEntries(
        namedVanilla,
        (r) => r.fish_caught,
        skinHashOf,
      ),
      villagerTrades: topVanillaEntries(
        namedVanilla,
        (r) => r.villager_trades,
        skinHashOf,
      ),
    },
  };
}
