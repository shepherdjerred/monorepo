package com.shepherdjerred.thestorm.sndbots.adapter.db;

import static com.shepherdjerred.thestorm.sndbots.adapter.db.generated.Tables.SNDBOTS_BOND_MEMORIES;
import static com.shepherdjerred.thestorm.sndbots.adapter.db.generated.Tables.SNDBOTS_PLAYER_BONDS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.sndbots.app.BondStore;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondMilestone;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondRecord;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondTracker;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jooq.Record;

/** {@link BondStore} over {@code sndbots_player_bonds} and {@code sndbots_bond_memories}. */
public final class JooqBondStore implements BondStore {

  private final StormDatabase database;

  public JooqBondStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<BondRecord>> loadAll() {
    return database.read(dsl -> {
      var memoriesByPair = loadMemories(dsl);
      return dsl.selectFrom(SNDBOTS_PLAYER_BONDS)
          .orderBy(SNDBOTS_PLAYER_BONDS.PLAYER_UUID, SNDBOTS_PLAYER_BONDS.PERSONALITY_ID)
          .fetch(row -> toBondRecord(row, memoriesByPair));
    });
  }

  @Override
  public CompletableFuture<Void> save(Collection<BondRecord> bonds) {
    var rows = List.copyOf(bonds);
    return database
        .write(dsl -> {
          for (var row : rows) {
            upsertBond(dsl, row);
            replaceMemories(dsl, row);
          }
          return rows.size();
        })
        .thenAccept(count -> {});
  }

  @Override
  public CompletableFuture<Void> deleteForPlayer(UUID player) {
    var playerId = player.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(SNDBOTS_BOND_MEMORIES)
              .where(SNDBOTS_BOND_MEMORIES.PLAYER_UUID.eq(playerId))
              .execute();
          return dsl.deleteFrom(SNDBOTS_PLAYER_BONDS)
              .where(SNDBOTS_PLAYER_BONDS.PLAYER_UUID.eq(playerId))
              .execute();
        })
        .thenAccept(count -> {});
  }

  private static void upsertBond(DSLContext dsl, BondRecord row) {
    var encodedMilestones = encodeMilestones(row.milestones());
    var firstMet = row.firstMet().toEpochMilli();
    var lastSeen = row.lastSeen().toEpochMilli();
    dsl.insertInto(SNDBOTS_PLAYER_BONDS)
        .set(SNDBOTS_PLAYER_BONDS.PLAYER_UUID, row.playerUuid().toString())
        .set(SNDBOTS_PLAYER_BONDS.PERSONALITY_ID, row.personalityId())
        .set(SNDBOTS_PLAYER_BONDS.LEVEL, row.level().rank())
        .set(SNDBOTS_PLAYER_BONDS.POINTS, row.points())
        .set(SNDBOTS_PLAYER_BONDS.MATCHES_TOGETHER, row.matchesTogether())
        .set(SNDBOTS_PLAYER_BONDS.WINS_TOGETHER, row.winsTogether())
        .set(SNDBOTS_PLAYER_BONDS.MATCHES_AGAINST, row.matchesAgainst())
        .set(SNDBOTS_PLAYER_BONDS.SHARED_KILLS, row.sharedKills())
        .set(SNDBOTS_PLAYER_BONDS.BEST_STAND_KILLS, row.bestStandKills())
        .set(SNDBOTS_PLAYER_BONDS.CLUTCH_SAVES, row.clutchSaves())
        .set(SNDBOTS_PLAYER_BONDS.CO_OBJECTIVES, row.coObjectives())
        .set(SNDBOTS_PLAYER_BONDS.CLUTCH_WINS, row.clutchWins())
        .set(SNDBOTS_PLAYER_BONDS.MILESTONES, encodedMilestones)
        .set(SNDBOTS_PLAYER_BONDS.FIRST_MET, firstMet)
        .set(SNDBOTS_PLAYER_BONDS.LAST_SEEN, lastSeen)
        .onConflict(SNDBOTS_PLAYER_BONDS.PLAYER_UUID, SNDBOTS_PLAYER_BONDS.PERSONALITY_ID)
        .doUpdate()
        .set(SNDBOTS_PLAYER_BONDS.LEVEL, row.level().rank())
        .set(SNDBOTS_PLAYER_BONDS.POINTS, row.points())
        .set(SNDBOTS_PLAYER_BONDS.MATCHES_TOGETHER, row.matchesTogether())
        .set(SNDBOTS_PLAYER_BONDS.WINS_TOGETHER, row.winsTogether())
        .set(SNDBOTS_PLAYER_BONDS.MATCHES_AGAINST, row.matchesAgainst())
        .set(SNDBOTS_PLAYER_BONDS.SHARED_KILLS, row.sharedKills())
        .set(SNDBOTS_PLAYER_BONDS.BEST_STAND_KILLS, row.bestStandKills())
        .set(SNDBOTS_PLAYER_BONDS.CLUTCH_SAVES, row.clutchSaves())
        .set(SNDBOTS_PLAYER_BONDS.CO_OBJECTIVES, row.coObjectives())
        .set(SNDBOTS_PLAYER_BONDS.CLUTCH_WINS, row.clutchWins())
        .set(SNDBOTS_PLAYER_BONDS.MILESTONES, encodedMilestones)
        .set(SNDBOTS_PLAYER_BONDS.FIRST_MET, firstMet)
        .set(SNDBOTS_PLAYER_BONDS.LAST_SEEN, lastSeen)
        .execute();
  }

  private static void replaceMemories(DSLContext dsl, BondRecord row) {
    var playerId = row.playerUuid().toString();
    dsl.deleteFrom(SNDBOTS_BOND_MEMORIES)
        .where(
            SNDBOTS_BOND_MEMORIES
                .PLAYER_UUID
                .eq(playerId)
                .and(SNDBOTS_BOND_MEMORIES.PERSONALITY_ID.eq(row.personalityId())))
        .execute();
    for (var memory : row.memories()) {
      dsl.insertInto(SNDBOTS_BOND_MEMORIES)
          .set(SNDBOTS_BOND_MEMORIES.ID, memory.id())
          .set(SNDBOTS_BOND_MEMORIES.PLAYER_UUID, memory.playerUuid().toString())
          .set(SNDBOTS_BOND_MEMORIES.PERSONALITY_ID, memory.personalityId())
          .set(SNDBOTS_BOND_MEMORIES.KIND, memory.kind().name())
          .set(SNDBOTS_BOND_MEMORIES.SALIENCE, memory.salience())
          .set(SNDBOTS_BOND_MEMORIES.MAP_ID, memory.mapId())
          .set(SNDBOTS_BOND_MEMORIES.DETAIL_COUNT, memory.detailCount())
          .set(SNDBOTS_BOND_MEMORIES.ROLE_TAG, memory.roleTag())
          .set(SNDBOTS_BOND_MEMORIES.RECORDED_AT, memory.recordedAt().toEpochMilli())
          .execute();
    }
  }

  private static Map<BondTracker.PairKey, List<BondMemory>> loadMemories(DSLContext dsl) {
    var grouped = new HashMap<BondTracker.PairKey, List<BondMemory>>();
    var rows =
        dsl.selectFrom(SNDBOTS_BOND_MEMORIES)
            .orderBy(
                SNDBOTS_BOND_MEMORIES.SALIENCE.desc(),
                SNDBOTS_BOND_MEMORIES.RECORDED_AT.desc(),
                SNDBOTS_BOND_MEMORIES.ID.asc())
            .fetch();
    for (var row : rows) {
      var memory = toMemory(row);
      var key = new BondTracker.PairKey(memory.playerUuid(), memory.personalityId());
      grouped.computeIfAbsent(key, _ -> new ArrayList<>()).add(memory);
    }
    return grouped;
  }

  private static BondRecord toBondRecord(
      Record row, Map<BondTracker.PairKey, List<BondMemory>> memoriesByPair) {
    var playerUuid = UUID.fromString(row.get(SNDBOTS_PLAYER_BONDS.PLAYER_UUID));
    var personalityId = row.get(SNDBOTS_PLAYER_BONDS.PERSONALITY_ID);
    var memories =
        memoriesByPair.getOrDefault(new BondTracker.PairKey(playerUuid, personalityId), List.of());
    return new BondRecord(
        playerUuid,
        personalityId,
        BondLevel.byRank(row.get(SNDBOTS_PLAYER_BONDS.LEVEL)),
        row.get(SNDBOTS_PLAYER_BONDS.POINTS),
        row.get(SNDBOTS_PLAYER_BONDS.MATCHES_TOGETHER),
        row.get(SNDBOTS_PLAYER_BONDS.WINS_TOGETHER),
        row.get(SNDBOTS_PLAYER_BONDS.MATCHES_AGAINST),
        row.get(SNDBOTS_PLAYER_BONDS.SHARED_KILLS),
        row.get(SNDBOTS_PLAYER_BONDS.BEST_STAND_KILLS),
        row.get(SNDBOTS_PLAYER_BONDS.CLUTCH_SAVES),
        row.get(SNDBOTS_PLAYER_BONDS.CO_OBJECTIVES),
        row.get(SNDBOTS_PLAYER_BONDS.CLUTCH_WINS),
        decodeMilestones(row.get(SNDBOTS_PLAYER_BONDS.MILESTONES)),
        memories,
        Instant.ofEpochMilli(row.get(SNDBOTS_PLAYER_BONDS.FIRST_MET)),
        Instant.ofEpochMilli(row.get(SNDBOTS_PLAYER_BONDS.LAST_SEEN)));
  }

  private static BondMemory toMemory(Record row) {
    return new BondMemory(
        row.get(SNDBOTS_BOND_MEMORIES.ID),
        UUID.fromString(row.get(SNDBOTS_BOND_MEMORIES.PLAYER_UUID)),
        row.get(SNDBOTS_BOND_MEMORIES.PERSONALITY_ID),
        BondMemory.Kind.valueOf(row.get(SNDBOTS_BOND_MEMORIES.KIND)),
        row.get(SNDBOTS_BOND_MEMORIES.SALIENCE),
        row.get(SNDBOTS_BOND_MEMORIES.MAP_ID),
        row.get(SNDBOTS_BOND_MEMORIES.DETAIL_COUNT),
        row.get(SNDBOTS_BOND_MEMORIES.ROLE_TAG),
        Instant.ofEpochMilli(row.get(SNDBOTS_BOND_MEMORIES.RECORDED_AT)));
  }

  private static String encodeMilestones(Set<BondMilestone> milestones) {
    if (milestones.isEmpty()) {
      return "";
    }
    return milestones.stream().sorted().map(BondMilestone::key).collect(Collectors.joining(","));
  }

  private static Set<BondMilestone> decodeMilestones(String raw) {
    if (raw.isBlank()) {
      return Set.of();
    }
    var result = EnumSet.noneOf(BondMilestone.class);
    for (var token : raw.split(",", -1)) {
      var trimmed = token.trim();
      if (trimmed.isEmpty()) {
        continue;
      }
      var milestone =
          BondMilestone.byKey(trimmed)
              .orElseThrow(() -> new IllegalStateException("unknown bond milestone: " + trimmed));
      result.add(milestone);
    }
    return Set.copyOf(result);
  }
}
