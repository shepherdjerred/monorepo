package com.shepherdjerred.thestorm.economy.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead.DailyLedgerFlow;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead.SupplySummary;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.domain.TransferRules;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqEconomyStatsReadTest {

  private static final Instant DAY_1 = Instant.parse("2026-10-01T10:00:00Z");
  private static final Instant DAY_2 = Instant.parse("2026-10-02T15:30:00Z");
  private static final AccountId SERVER = new AccountId.Server();
  private static final AccountId.Player ALICE = new AccountId.Player(new UUID(0, 1));
  private static final AccountId.Player BOB = new AccountId.Player(new UUID(0, 2));
  private static final AccountId.Town TOWN_A = new AccountId.Town(new UUID(1, 1));
  private static final AccountId.Town TOWN_B = new AccountId.Town(new UUID(1, 2));

  @TempDir Path directory;

  private StormDatabase database;
  private JooqEconomyStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("economy-stats.db"));
    database.migrate("economy", JooqEconomyStatsReadTest.class.getClassLoader());
    stats = new JooqEconomyStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private JooqLedgerStore storeAt(Instant instant) {
    return new JooqLedgerStore(database, InstantSource.fixed(instant), TransferRules.standard());
  }

  @Test
  void emptyDatabaseReturnsZeroesAndEmptyCollections() throws Exception {
    assertThat(await(stats.supplySummary())).isEqualTo(new SupplySummary(0L, 0L, 0L));
    assertThat(await(stats.dailyLedgerFlows(DAY_1, 1))).isEmpty();
    assertThat(await(stats.allTownTreasuries())).isEmpty();
    assertThat(await(stats.knownPlayers())).isEmpty();
  }

  @Test
  void recordedNamesSkipPlayersWhoHaveNotJoinedSinceNamesWereKept() throws Exception {
    var named = new UUID(0, 1);
    await(
        database.write(dsl -> {
          dsl.execute(
              "insert into economy_player_seen (player_id, first_seen, last_name, updated_at) values (?, ?, ?, ?)",
              named.toString(),
              0L,
              "Alice",
              DAY_1.toEpochMilli());
          dsl.execute(
              "insert into economy_player_seen (player_id, first_seen) values (?, 0)",
              new UUID(0, 2).toString());
          return 0;
        }));

    assertThat(await(stats.recordedNames()))
        .containsExactly(new RecordedName(named, "Alice", DAY_1));
  }

  @Test
  void supplySummaryTownTreasuriesAndKnownPlayersAggregateBalances() throws Exception {
    var store = storeAt(DAY_1);
    await(store.transfer(SERVER, ALICE, Money.crystals(400), "starting-balance"));
    await(store.transfer(SERVER, BOB, Money.crystals(250), "starting-balance"));
    await(store.transfer(SERVER, TOWN_A, Money.crystals(1_000), "grant"));
    await(store.transfer(SERVER, TOWN_B, Money.crystals(500), "grant"));
    await(store.transfer(SERVER, ALICE, Money.sndCredits(12), "rwf:win"));
    await(store.transfer(SERVER, TOWN_A, Money.sndCredits(3), "rwf:bonus"));

    assertThat(await(stats.supplySummary())).isEqualTo(new SupplySummary(650L, 1_500L, 15L));
    assertThat(await(stats.allTownTreasuries()))
        .containsOnly(Map.entry(TOWN_A.townId(), 1_000L), Map.entry(TOWN_B.townId(), 500L));
    assertThat(await(stats.knownPlayers())).containsExactlyInAnyOrder(ALICE.uuid(), BOB.uuid());
  }

  @Test
  void dailyLedgerFlowsKeepsTheEntireOldestUtcDayThroughCapture() throws Exception {
    var midnight = Instant.parse("2026-10-01T00:00:00Z");
    for (var when : new Instant[] {midnight.minusMillis(1), midnight, DAY_1, DAY_2.plusMillis(1)}) {
      await(storeAt(when).transfer(SERVER, ALICE, Money.crystals(100), "grant"));
    }
    assertThat(await(stats.dailyLedgerFlows(DAY_2, 2)))
        .containsExactly(new DailyLedgerFlow("2026-10-01", "admin", 200L, 0L, 200L));
  }

  @Test
  void dailyLedgerFlowsAggregatesServerInflowsAndOutflowsAndIgnoresP2pAndOlderRows()
      throws Exception {
    var oldStore = storeAt(DAY_1.minusSeconds(3600 * 24));
    await(oldStore.transfer(SERVER, ALICE, Money.crystals(500), "starting-balance"));

    var day1 = storeAt(DAY_1);
    await(day1.transfer(SERVER, BOB, Money.crystals(300), "starting-balance"));
    await(day1.transfer(SERVER, ALICE, Money.crystals(100), "starting-balance"));
    await(day1.transfer(SERVER, ALICE, Money.sndCredits(100), "starting-balance"));
    await(day1.transfer(ALICE, BOB, Money.crystals(50), "pay"));
    await(day1.transfer(ALICE, SERVER, Money.crystals(80), "lock:12"));

    var day2 = storeAt(DAY_2);
    await(day2.transfer(SERVER, TOWN_A, Money.crystals(200), "eco-give by Example"));
    await(day2.transfer(TOWN_A, SERVER, Money.crystals(75), "eco-take by Example"));
    await(day2.transfer(ALICE, SERVER, Money.crystals(10), "shop:1:buy"));
    await(day2.transfer(BOB, SERVER, Money.crystals(20), "shop:2:buy"));

    assertThat(await(stats.dailyLedgerFlows(DAY_2, 2)))
        .containsExactly(
            new DailyLedgerFlow("2026-10-01", "lock:", 0L, 80L, -80L),
            new DailyLedgerFlow("2026-10-01", "starting-balance", 400L, 0L, 400L),
            new DailyLedgerFlow("2026-10-02", "admin", 200L, 75L, 125L),
            new DailyLedgerFlow("2026-10-02", "shop:", 0L, 30L, -30L));
  }
}
