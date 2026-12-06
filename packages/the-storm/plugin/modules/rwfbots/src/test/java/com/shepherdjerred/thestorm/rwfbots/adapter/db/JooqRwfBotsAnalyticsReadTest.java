package com.shepherdjerred.thestorm.rwfbots.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.rwfbots.app.PersonalityStats;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead.BotPersonalitySummary;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead.PlayerBotBondSummary;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondRecord;
import com.shepherdjerred.thestorm.rwfbots.domain.director.Rating;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Verifies {@link JooqRwfBotsAnalyticsRead} against a real temporary SQLite database. */
final class JooqRwfBotsAnalyticsReadTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-000000000001");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-000000000002");
  private static final Instant T0 = Instant.parse("2026-10-03T12:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;
  private JooqPersonalityStatsStore personalityStats;
  private JooqBondStore bondStore;
  private JooqRwfBotsAnalyticsRead analytics;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("rwfbots", getClass().getClassLoader());
    personalityStats = new JooqPersonalityStatsStore(database);
    bondStore = new JooqBondStore(database);
    analytics =
        new JooqRwfBotsAnalyticsRead(
            database, Map.of("ash", "Ash", "ember", "Ember", "flint", "Flint"));
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void emptyTablesReturnEmptyListsAndRejectNonPositiveLimits() {
    assertThat(analytics.topPersonalities(5).join()).isEmpty();
    assertThat(analytics.topBonds(ALICE, 5).join()).isEmpty();
    assertThatIllegalArgumentException().isThrownBy(() -> analytics.topPersonalities(0));
    assertThatIllegalArgumentException().isThrownBy(() -> analytics.topBonds(ALICE, 0));
  }

  @Test
  void topPersonalitiesFiltersZeroMatchRowsOrdersByMuThenWinsAndResolvesNames() {
    var ash = new PersonalityStats("ash", 5, 4, 20, 8, 3, 2, new Rating(30.0, 5.5), T0);
    var ember = new PersonalityStats("ember", 6, 3, 18, 9, 1, 4, new Rating(30.0, 6.0), T0);
    var retired = new PersonalityStats("old-bot", 4, 2, 10, 7, 1, 1, new Rating(31.5, 4.5), T0);
    var unused = PersonalityStats.fresh("flint", new Rating(40.0, 8.0), T0);
    personalityStats.save(List.of(ash, ember, retired, unused)).join();

    assertThat(analytics.topPersonalities(10).join())
        .containsExactly(
            new BotPersonalitySummary("old-bot", "old-bot", 4, 2, 10, 7, 1, 1, 31.5, 4.5),
            new BotPersonalitySummary("ash", "Ash", 5, 4, 20, 8, 3, 2, 30.0, 5.5),
            new BotPersonalitySummary("ember", "Ember", 6, 3, 18, 9, 1, 4, 30.0, 6.0));
    assertThat(analytics.topPersonalities(2).join())
        .extracting(BotPersonalitySummary::personalityId)
        .containsExactly("old-bot", "ash");
  }

  @Test
  void topBondsScopesToPlayerOrdersByPointsThenMatchesTogetherAndResolvesNames() {
    var aliceAsh =
        new BondRecord(
            ALICE,
            "ash",
            BondLevel.SQUADMATE,
            150,
            6,
            4,
            2,
            12,
            5,
            3,
            4,
            1,
            Set.of(),
            List.of(),
            T0,
            T0);
    var aliceEmber =
        new BondRecord(
            ALICE,
            "ember",
            BondLevel.SQUADMATE,
            150,
            8,
            5,
            1,
            10,
            4,
            2,
            3,
            0,
            Set.of(),
            List.of(),
            T0,
            T0);
    var aliceRetired =
        new BondRecord(
            ALICE,
            "old-bot",
            BondLevel.FAMILIAR,
            45,
            2,
            1,
            0,
            3,
            2,
            0,
            1,
            0,
            Set.of(),
            List.of(),
            T0,
            T0);
    var bobFlint =
        new BondRecord(
            BOB,
            "flint",
            BondLevel.BATTLE_BUDDY,
            300,
            12,
            9,
            1,
            20,
            6,
            5,
            7,
            2,
            Set.of(),
            List.of(),
            T0,
            T0);
    bondStore.save(List.of(aliceAsh, aliceEmber, aliceRetired, bobFlint)).join();

    assertThat(analytics.topBonds(ALICE, 10).join())
        .containsExactly(
            new PlayerBotBondSummary(
                "ember", "Ember", BondLevel.SQUADMATE.rank(), 150, 8, 5, 1, 2, 3),
            new PlayerBotBondSummary("ash", "Ash", BondLevel.SQUADMATE.rank(), 150, 6, 4, 2, 3, 4),
            new PlayerBotBondSummary(
                "old-bot", "old-bot", BondLevel.FAMILIAR.rank(), 45, 2, 1, 0, 0, 1));
    assertThat(analytics.topBonds(ALICE, 2).join())
        .extracting(PlayerBotBondSummary::personalityId)
        .containsExactly("ember", "ash");
    assertThat(analytics.topBonds(BOB, 5).join())
        .containsExactly(
            new PlayerBotBondSummary(
                "flint", "Flint", BondLevel.BATTLE_BUDDY.rank(), 300, 12, 9, 1, 5, 7));
  }
}
