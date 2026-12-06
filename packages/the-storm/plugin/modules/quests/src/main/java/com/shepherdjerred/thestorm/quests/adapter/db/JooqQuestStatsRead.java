package com.shepherdjerred.thestorm.quests.adapter.db;

import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_COMPLETION;
import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_DISCOVERY;
import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_PLAYER;
import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_REPUTATION;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.quests.app.QuestStatsRead;
import com.shepherdjerred.thestorm.quests.domain.board.BoardQuests;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** {@link QuestStatsRead} over the quests SQLite tables. */
public final class JooqQuestStatsRead implements QuestStatsRead {

  private final StormDatabase database;

  public JooqQuestStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<PlayerQuestDetail> playerDetail(UUID player) {
    return database.read(dsl -> readDetail(dsl, player.toString()));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(QUESTS_PLAYER.PLAYER_ID)
                .from(QUESTS_PLAYER)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }

  private static PlayerQuestDetail readDetail(DSLContext dsl, String id) {
    var points =
        dsl.select(QUESTS_PLAYER.POINTS)
            .from(QUESTS_PLAYER)
            .where(QUESTS_PLAYER.PLAYER_ID.eq(id))
            .fetchOptional(QUESTS_PLAYER.POINTS);
    if (points.isEmpty()) {
      return PlayerQuestDetail.EMPTY;
    }
    var completions =
        dsl.select(QUESTS_COMPLETION.QUEST_ID, QUESTS_COMPLETION.TIMES)
            .from(QUESTS_COMPLETION)
            .where(QUESTS_COMPLETION.PLAYER_ID.eq(id))
            .fetch();
    var questsCompleted = 0;
    var dailyBountiesCompleted = 0;
    var weeklyBountiesCompleted = 0;
    for (var row : completions) {
      var questId = row.value1();
      var times = row.value2();
      if (questId.startsWith(BoardQuests.DAILY_PREFIX)) {
        dailyBountiesCompleted += times;
      } else if (questId.startsWith(BoardQuests.WEEKLY_PREFIX)) {
        weeklyBountiesCompleted += times;
      } else {
        questsCompleted++;
      }
    }
    var collections =
        dsl.select(QUESTS_DISCOVERY.COLLECTION)
            .from(QUESTS_DISCOVERY)
            .where(QUESTS_DISCOVERY.PLAYER_ID.eq(id))
            .orderBy(QUESTS_DISCOVERY.COLLECTION.asc())
            .fetch(QUESTS_DISCOVERY.COLLECTION);
    var reputations =
        new TreeMap<>(
            dsl.select(QUESTS_REPUTATION.FACTION, QUESTS_REPUTATION.VALUE)
                .from(QUESTS_REPUTATION)
                .where(QUESTS_REPUTATION.PLAYER_ID.eq(id))
                .fetchMap(QUESTS_REPUTATION.FACTION, QUESTS_REPUTATION.VALUE));
    return new PlayerQuestDetail(
        questsCompleted,
        points.get(),
        collections,
        reputations,
        dailyBountiesCompleted,
        weeklyBountiesCompleted);
  }
}
