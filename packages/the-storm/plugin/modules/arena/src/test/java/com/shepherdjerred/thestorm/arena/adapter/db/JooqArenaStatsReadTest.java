package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead.PlayerArenaSummary;
import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead.SurvivalRunProgress;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.app.store.RewardStore;
import com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Verifies {@link JooqArenaStatsRead} against a real temporary SQLite database. */
final class JooqArenaStatsReadTest {

  @TempDir Path directory;
  private StormDatabase database;
  private JooqLeaderboardStore leaderboard;
  private JooqRewardStore rewards;
  private JooqSurvivalProgress survival;
  private JooqArenaStatsRead statsRead;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("arena", getClass().getClassLoader());
    leaderboard = new JooqLeaderboardStore(database);
    rewards = new JooqRewardStore(database);
    survival = new JooqSurvivalProgress(database);
    statsRead = new JooqArenaStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void emptyDatabaseReturnsEmptySummaryAndNoKnownPlayers() {
    assertThat(statsRead.playerSummary(ALICE).join())
        .isEqualTo(new PlayerArenaSummary(Map.of(), 0, Map.of(), Optional.empty()));
    assertThat(statsRead.knownPlayers().join()).isEmpty();
  }

  @Test
  void playerSummaryAggregatesBestWavesVaultClaimsAndSurvivalProgress() {
    leaderboard.record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 24, T0)).join();
    leaderboard.record(new LeaderboardStore.Result(ALICE, "Alice", "maze", 51, T0)).join();
    var day = LocalDate.of(2026, 10, 3);
    var loot = ItemData.of(new byte[] {1, 2, 3});
    rewards.claimVault(new RewardStore.VaultClaim(ALICE, 10, day, loot, T0)).join();
    rewards.claimVault(new RewardStore.VaultClaim(ALICE, 20, day, loot, T0)).join();
    rewards.claimVault(new RewardStore.VaultClaim(ALICE, 10, day.plusDays(1), loot, T0)).join();

    var run1 = UUID.randomUUID();
    var run2 = UUID.randomUUID();
    survival.credit(new SurvivalProgress.Credit(ALICE, run1, "round:1", 10)).join();
    survival.credit(new SurvivalProgress.Credit(ALICE, run1, "round:4", 10)).join();
    survival
        .credit(new SurvivalProgress.Credit(ALICE, run1, "kill:" + UUID.randomUUID(), 25))
        .join();
    survival.credit(new SurvivalProgress.Credit(ALICE, run2, "round:12", 10)).join();

    var summary = statsRead.playerSummary(ALICE).join();
    assertThat(summary.bestWaves())
        .containsExactlyInAnyOrderEntriesOf(Map.of("colosseum", 24, "maze", 51));
    assertThat(summary.vaultsClaimed()).isEqualTo(3);
    assertThat(summary.survivalProgress())
        .containsExactlyEntriesOf(
            Map.of(
                ArenaStatsRead.SURVIVAL_SCOPE,
                new SurvivalRunProgress(ArenaStatsRead.SURVIVAL_SCOPE, 2, 55L, 12)));
  }

  @Test
  void killOnlySurvivalRunCountsRunAndXpWithZeroBestEvent() {
    var run = UUID.randomUUID();
    survival.credit(new SurvivalProgress.Credit(BOB, run, "kill:" + UUID.randomUUID(), 15)).join();

    var summary = statsRead.playerSummary(BOB).join();
    assertThat(summary.bestWaves()).isEmpty();
    assertThat(summary.vaultsClaimed()).isZero();
    assertThat(summary.survivalProgress())
        .containsExactlyEntriesOf(
            Map.of(
                ArenaStatsRead.SURVIVAL_SCOPE,
                new SurvivalRunProgress(ArenaStatsRead.SURVIVAL_SCOPE, 1, 15L, 0)));
  }

  @Test
  void knownPlayersUnionsPlayersAcrossAllThreeTables() {
    leaderboard.record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 15, T0)).join();
    rewards
        .claimVault(
            new RewardStore.VaultClaim(
                BOB, 10, LocalDate.of(2026, 10, 3), ItemData.of(new byte[] {1}), T0))
        .join();
    survival.credit(new SurvivalProgress.Credit(CAROL, UUID.randomUUID(), "round:1", 10)).join();

    assertThat(statsRead.knownPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB, CAROL);
  }

  @Test
  void recordedNamesCarryWhenTheBestWaveWasReached() {
    leaderboard.record(new LeaderboardStore.Result(ALICE, "Alice", "colosseum", 3, T0)).join();
    leaderboard.record(new LeaderboardStore.Result(BOB, " ", "colosseum", 2, T0)).join();

    assertThat(statsRead.recordedNames().join())
        .containsExactlyInAnyOrder(
            new RecordedName(ALICE, "Alice", T0), new RecordedName(BOB, " ", T0));
  }

  @Test
  void theFavoriteClassIsTheOneMostRunsWereFinishedAsUntilAReset() {
    playedAs("knight", 0);
    playedAs("medic", 1);
    assertThat(statsRead.playerSummary(ALICE).join().favoriteClass()).contains("medic");

    playedAs("knight", 2);
    playedAs("medic", 3);
    playedAs("knight", 4);
    assertThat(statsRead.playerSummary(ALICE).join().favoriteClass()).contains("knight");

    new JooqPlayerReset(database).reset(ALICE).join();
    assertThat(statsRead.playerSummary(ALICE).join().favoriteClass()).isEmpty();
    assertThat(statsRead.playerSummary(BOB).join().favoriteClass()).contains("archer");
  }

  @Test
  void aRunWithoutClassesLeavesTheFavoriteClassAlone() {
    new JooqClassRunStore(database)
        .record(run(0, fighter(CAROL, "Carol", Optional.empty())))
        .join();

    assertThat(statsRead.playerSummary(CAROL).join().favoriteClass()).isEmpty();
  }

  private void playedAs(String arenaClass, long hour) {
    new JooqClassRunStore(database)
        .record(
            run(
                hour,
                fighter(ALICE, "Alice", Optional.of(arenaClass)),
                fighter(BOB, "Bob", Optional.of("archer"))))
        .join();
  }

  private static ArenaRun run(long hour, ArenaRun.Fighter... fighters) {
    var ended = T0.plusSeconds(hour * 3600);
    return new ArenaRun(
        UUID.randomUUID(),
        new ArenaRun.Arena("colosseum", ArenaRun.Mode.CLASSIC),
        new ArenaRun.Course(T0, ended, ArenaRun.Ending.FALLEN, List.of()),
        List.of(fighters));
  }

  private static ArenaRun.Fighter fighter(UUID id, String name, Optional<String> arenaClass) {
    return new ArenaRun.Fighter(
        new ArenaRun.Who(id, name, arenaClass),
        new ArenaRun.Combat(1, 0, Map.of()),
        new ArenaRun.Earned(0, 0, 0, 0),
        ArenaRun.Progress.NONE);
  }
}
