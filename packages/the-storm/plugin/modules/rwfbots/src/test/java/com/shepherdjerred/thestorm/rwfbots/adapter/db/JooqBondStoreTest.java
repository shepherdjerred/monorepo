package com.shepherdjerred.thestorm.rwfbots.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMilestone;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondRecord;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * The bond store round-trips bond records and memories, replaces prior memories on update, and
 * deletes one player's records without touching others.
 */
final class JooqBondStoreTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-000000000001");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-000000000002");
  private static final Instant T0 = Instant.parse("2026-10-03T12:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("rwfbots", getClass().getClassLoader());
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void recordsAndMemoriesRoundTripAndSavingAgainReplaces() {
    var store = new JooqBondStore(database);
    var stand =
        new BondMemory(
            BondMemory.idFor(ALICE, "ash", BondMemory.Kind.LAST_STAND, "castle"),
            ALICE,
            "ash",
            BondMemory.Kind.LAST_STAND,
            250,
            "castle",
            10,
            "",
            T0);
    var save =
        new BondMemory(
            BondMemory.idFor(ALICE, "ash", BondMemory.Kind.CLUTCH_SAVE, "valley"),
            ALICE,
            "ash",
            BondMemory.Kind.CLUTCH_SAVE,
            180,
            "valley",
            2,
            "BOT_SAVED",
            T0.plusSeconds(30));
    var aliceAsh =
        new BondRecord(
            ALICE,
            "ash",
            BondLevel.SQUADMATE,
            140,
            4,
            3,
            1,
            12,
            10,
            1,
            2,
            1,
            Set.of(BondMilestone.FIRST_FIGHT, BondMilestone.STAND_OF_TEN),
            List.of(stand, save),
            T0,
            T0.plusSeconds(60));
    var bobEmber = BondRecord.fresh(BOB, "ember", T0);

    store.save(List.of(aliceAsh, bobEmber)).join();
    assertThat(store.loadAll().join()).containsExactly(aliceAsh, bobEmber);

    var updatedAliceAsh =
        new BondRecord(
            ALICE,
            "ash",
            BondLevel.BATTLE_BUDDY,
            270,
            6,
            4,
            1,
            18,
            10,
            3,
            2,
            1,
            Set.of(
                BondMilestone.FIRST_FIGHT,
                BondMilestone.HELD_THE_LINE,
                BondMilestone.CLUTCH_SAVIOR,
                BondMilestone.STAND_OF_TEN),
            List.of(stand),
            T0,
            T0.plusSeconds(300));
    store.save(List.of(updatedAliceAsh)).join();

    var loaded = store.loadAll().join();
    assertThat(loaded).containsExactly(updatedAliceAsh, bobEmber);
    assertThat(loaded.getFirst().memories()).containsExactly(stand);
  }

  @Test
  void deleteForPlayerRemovesOnlyThatPlayersBondsAndMemories() {
    var store = new JooqBondStore(database);
    var memory =
        new BondMemory(
            BondMemory.idFor(ALICE, "ash", BondMemory.Kind.CO_PLANT, "valley"),
            ALICE,
            "ash",
            BondMemory.Kind.CO_PLANT,
            150,
            "valley",
            1,
            "NUKE",
            T0);
    var aliceAsh =
        new BondRecord(
            ALICE,
            "ash",
            BondLevel.FAMILIAR,
            45,
            2,
            1,
            0,
            3,
            3,
            0,
            1,
            0,
            Set.of(BondMilestone.FIRST_FIGHT),
            List.of(memory),
            T0,
            T0);
    var bobEmber = BondRecord.fresh(BOB, "ember", T0);

    store.save(List.of(aliceAsh, bobEmber)).join();
    store.deleteForPlayer(ALICE).join();

    assertThat(store.loadAll().join()).containsExactly(bobEmber);
  }

  @Test
  void anEmptyTableLoadsNothing() {
    assertThat(new JooqBondStore(database).loadAll().join()).isEmpty();
  }
}
