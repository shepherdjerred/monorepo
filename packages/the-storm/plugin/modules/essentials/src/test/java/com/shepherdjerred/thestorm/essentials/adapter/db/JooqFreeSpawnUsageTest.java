package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_TELEPORT_CONFIRMATIONS;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.app.store.TeleportUsageStore.Confirmation;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqFreeSpawnUsageTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Instant T0 = Instant.parse("2026-09-25T12:00:00Z");
  private static final LocalDate DAY = LocalDate.of(2026, 9, 25);

  @TempDir Path directory;
  private StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("essentials", JooqFreeSpawnUsageTest.class.getClassLoader());
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void dailyFreeSpawnConfirmIsIdempotentPersistsAcrossReopenAndIsScopedByDay() {
    var store = new JooqTeleportUsageStore(database);
    var operation = UUID.randomUUID();
    var confirmation =
        new Confirmation(
            ALICE,
            operation,
            TeleportKind.SPAWN,
            T0.plusSeconds(30),
            Optional.empty(),
            Optional.of(DAY));

    store.confirm(confirmation).join();
    store.confirm(confirmation).join();

    var today = store.find(ALICE, 5, DAY).join().orElseThrow();
    assertThat(today.until(TeleportKind.SPAWN)).isEqualTo(T0.plusSeconds(30));
    assertThat(today.paidArrivals()).isEmpty();
    assertThat(today.freeSpawnsOn(DAY)).isEqualTo(1);

    var tomorrow = store.find(ALICE, 5, DAY.plusDays(1)).join().orElseThrow();
    assertThat(tomorrow.freeSpawnsOn(DAY.plusDays(1))).isZero();
    assertThat(store.find(BOB, 5, DAY).join()).isEmpty();

    // Reopen from disk to prove free_spawn_day persists across restarts.
    reopenDatabase();
    var persisted = new JooqTeleportUsageStore(database).find(ALICE, 5, DAY).join().orElseThrow();
    assertThat(persisted.freeSpawnsOn(DAY)).isEqualTo(1);
    assertThat(persisted.paidArrivals()).isEmpty();
  }

  private void reopenDatabase() {
    database.close();
    database = StormDatabase.open(directory.resolve("t.db"));
  }

  @Test
  void findLoadsDailyFreeSpawnCountEvenWithoutACooldownRow() {
    database
        .write(dsl -> {
          dsl.insertInto(ESSENTIALS_TELEPORT_CONFIRMATIONS)
              .set(ESSENTIALS_TELEPORT_CONFIRMATIONS.ID, UUID.randomUUID().toString())
              .set(ESSENTIALS_TELEPORT_CONFIRMATIONS.PLAYER, ALICE.toString())
              .set(ESSENTIALS_TELEPORT_CONFIRMATIONS.KIND, TeleportKind.SPAWN.id())
              .set(ESSENTIALS_TELEPORT_CONFIRMATIONS.COOLDOWN_UNTIL, T0.toEpochMilli())
              .set(ESSENTIALS_TELEPORT_CONFIRMATIONS.FREE_SPAWN_DAY, DAY.toString())
              .execute();
          return Boolean.TRUE;
        })
        .join();

    var store = new JooqTeleportUsageStore(database);
    var found = store.find(ALICE, 5, DAY).join().orElseThrow();
    assertThat(found.cooldownUntil()).isEmpty();
    assertThat(found.paidArrivals()).isEmpty();
    assertThat(found.freeSpawnsOn(DAY)).isEqualTo(1);
    assertThat(store.find(ALICE, 5, DAY.plusDays(1)).join()).isEmpty();
  }

  @Test
  void playerResetWipesDailyFreeSpawnConfirmations() {
    var store = new JooqTeleportUsageStore(database);
    store
        .confirm(
            new Confirmation(
                ALICE,
                UUID.randomUUID(),
                TeleportKind.SPAWN,
                T0.plusSeconds(30),
                Optional.empty(),
                Optional.of(DAY)))
        .join();
    store
        .confirm(
            new Confirmation(
                BOB,
                UUID.randomUUID(),
                TeleportKind.SPAWN,
                T0.plusSeconds(30),
                Optional.empty(),
                Optional.of(DAY)))
        .join();

    new JooqPlayerReset(database).reset(ALICE, T0.plusSeconds(60)).join();

    assertThat(store.find(ALICE, 5, DAY).join()).isEmpty();
    assertThat(store.find(BOB, 5, DAY).join().orElseThrow().freeSpawnsOn(DAY)).isEqualTo(1);
  }
}
