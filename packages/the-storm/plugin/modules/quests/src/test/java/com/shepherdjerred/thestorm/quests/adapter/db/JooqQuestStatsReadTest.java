package com.shepherdjerred.thestorm.quests.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.quests.app.QuestStatsRead.PlayerQuestDetail;
import com.shepherdjerred.thestorm.quests.domain.state.Board;
import com.shepherdjerred.thestorm.quests.domain.state.Completion;
import com.shepherdjerred.thestorm.quests.domain.state.PlayerQuests;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqQuestStatsReadTest {

  private static final UUID ALICE = new UUID(1, 1);
  private static final UUID BOB = new UUID(1, 2);
  private static final Instant AT = Instant.parse("2026-09-23T19:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;
  private JooqQuestStore store;
  private JooqQuestStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("quests.db"));
    database.migrate("quests", getClass().getClassLoader());
    store = new JooqQuestStore(database);
    stats = new JooqQuestStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void unknownPlayerReturnsEmptyDetailAndEmptyKnownPlayers() {
    assertThat(stats.playerDetail(ALICE).join()).isEqualTo(PlayerQuestDetail.EMPTY);
    assertThat(stats.knownPlayers().join()).isEmpty();
  }

  @Test
  void readsQuestsPointsCollectionsReputationsAndBounties() {
    var aliceState =
        new PlayerQuests(
            ALICE,
            Map.of(),
            Map.of(
                "intro", new Completion(1, AT),
                "smith", new Completion(3, AT),
                "daily-1", new Completion(4, AT),
                "daily-2", new Completion(2, AT),
                "weekly-1", new Completion(5, AT)),
            Map.of(),
            Map.of("townsfolk", 15L, "merchants", -2L),
            42L,
            Optional.empty(),
            Board.EMPTY,
            Map.of(),
            Map.of("relic-b", AT, "relic-a", AT));
    store.save(aliceState).join();
    store.save(PlayerQuests.empty(BOB).withPoints(5L)).join();

    var detail = stats.playerDetail(ALICE).join();
    assertThat(detail.questsCompleted()).isEqualTo(2);
    assertThat(detail.points()).isEqualTo(42L);
    assertThat(detail.collections()).containsExactly("relic-a", "relic-b");
    assertThat(detail.reputations())
        .containsExactlyInAnyOrderEntriesOf(Map.of("townsfolk", 15L, "merchants", -2L));
    assertThat(detail.dailyBountiesCompleted()).isEqualTo(6);
    assertThat(detail.weeklyBountiesCompleted()).isEqualTo(5);

    assertThat(stats.knownPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB);
  }
}
