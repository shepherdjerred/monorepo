package com.shepherdjerred.thestorm.qol.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.qol.app.QolStatsRead.PlayerQolSummary;
import com.shepherdjerred.thestorm.qol.app.store.GraveStore;
import com.shepherdjerred.thestorm.qol.domain.bank.BankRole;
import com.shepherdjerred.thestorm.qol.domain.bank.StoredBank;
import com.shepherdjerred.thestorm.qol.domain.bank.StoredBank.Spot;
import com.shepherdjerred.thestorm.qol.domain.grave.Grave;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveItem;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePos;
import com.shepherdjerred.thestorm.qol.domain.grave.ItemBytes;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqQolStatsReadTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Instant T0 = Instant.parse("2026-09-25T12:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;
  private JooqGraveStore graves;
  private JooqBankStore banks;
  private JooqQolStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("qol.db"));
    database.migrate("qol", getClass().getClassLoader());
    graves = new JooqGraveStore(database);
    banks = new JooqBankStore(database);
    stats = new JooqQolStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static GraveContents grave(int id, UUID owner, int x) {
    var item = new GraveItem(0, OptionalInt.of(0), ItemBytes.of(new byte[] {1, 2, 3}));
    return new GraveContents(
        new Grave(
            new UUID(0, id),
            owner,
            "Player" + id,
            new GravePos("world", x, 64, 0),
            T0.plusSeconds(id),
            "minecraft:air"),
        List.of(item));
  }

  @Test
  void unknownPlayerReturnsEmptySummary() {
    assertThat(stats.playerSummary(ALICE).join()).isEqualTo(PlayerQolSummary.EMPTY);
  }

  @Test
  void summarizesGravesAndOwnedDepositBanksPerPlayer() {
    var recovered = grave(1, ALICE, 10);
    var active = grave(2, ALICE, 20);
    var expired = grave(3, ALICE, 30);
    var bobsGrave = grave(4, BOB, 40);

    graves.create(recovered).join();
    graves.take(recovered.grave().id(), Set.of(0)).join();
    graves.deleteEmpty(recovered.grave().id()).join();

    graves.create(active).join();

    graves.create(expired).join();
    graves
        .beginExpiry(
            expired.grave().id(), new GraveStore.Notice(ALICE, "Grave expired", T0.plusSeconds(60)))
        .join();

    graves.create(bobsGrave).join();

    var spot = new Spot("world", 1, 64, 1);
    banks.save(new StoredBank("bank-1", ALICE, spot, spot, Map.of(), List.of())).join();
    banks.save(new StoredBank("bank-2", ALICE, spot, spot, Map.of(), List.of())).join();
    banks
        .save(new StoredBank("bank-3", BOB, spot, spot, Map.of(ALICE, BankRole.MANAGE), List.of()))
        .join();

    assertThat(stats.playerSummary(ALICE).join()).isEqualTo(new PlayerQolSummary(3, 1, 1, 2));
    assertThat(stats.playerSummary(BOB).join()).isEqualTo(new PlayerQolSummary(1, 0, 0, 1));
  }
}
