package com.shepherdjerred.thestorm.landmarks.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.landmarks.app.Owed;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqLandmarkStoreTest {
  private static final Instant READY = Instant.parse("2026-11-07T12:30:00Z");
  private static final UUID WORLD = new UUID(1, 1);
  private static final UUID ANN = new UUID(0, 1);
  private static final UUID BEN = new UUID(0, 2);
  private static final String SPIRE = "storm-spire-1";

  @TempDir Path directory;
  private StormDatabase database;
  private JooqLandmarkStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("storm.db"));
    database.migrate("landmarks", getClass().getClassLoader());
    store = new JooqLandmarkStore(database, WORLD);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void theFirstWinAtEachSitePaysInFullAndOnce() {
    store.won(SPIRE, List.of(ANN, BEN), READY).join();
    assertThat(store.take(SPIRE, ANN).join()).isEqualTo(new Owed(1, 0));
    assertThat(store.take(SPIRE, ANN).join()).isEqualTo(Owed.NOTHING);
    assertThat(store.take("storm-spire-2", BEN).join()).isEqualTo(Owed.NOTHING);

    store.won(SPIRE, List.of(ANN, BEN), READY.plusSeconds(60)).join();
    assertThat(store.take(SPIRE, ANN).join()).isEqualTo(new Owed(0, 1));
    assertThat(store.take(SPIRE, BEN).join()).isEqualTo(new Owed(1, 1));

    store.won("storm-spire-2", List.of(ANN), READY).join();
    assertThat(store.take("storm-spire-2", ANN).join()).isEqualTo(new Owed(1, 0));
  }

  @Test
  void everySiteAPlayerHasWonIsRemembered() {
    store.won(SPIRE, List.of(ANN), READY).join();
    store.won(SPIRE, List.of(ANN), READY).join();
    store.won("root-hollow-1", List.of(ANN, BEN), READY).join();
    store.take(SPIRE, ANN).join();
    assertThat(store.wins(ANN).join()).containsExactlyInAnyOrder(SPIRE, "root-hollow-1");
    assertThat(store.wins(BEN).join()).containsExactly("root-hollow-1");
  }

  @Test
  void aRewardSurvivesARestartAndAPlayerWhoLeft() {
    store.won(SPIRE, List.of(ANN), READY).join();
    database.close();
    open();
    assertThat(store.rests().join()).isEqualTo(Map.of(SPIRE, READY));
    var owed = store.take(SPIRE, ANN).join();
    store.giveBack(SPIRE, ANN, owed).join();
    assertThat(store.take(SPIRE, ANN).join()).isEqualTo(new Owed(1, 0));
  }

  @Test
  void aContainerPaysEachPlayerOnce() {
    assertThat(store.open("1 2 3", ANN, READY).join()).isTrue();
    assertThat(store.open("1 2 3", ANN, READY).join()).isFalse();
    assertThat(store.open("1 2 3", BEN, READY).join()).isTrue();
    store.close("1 2 3", ANN).join();
    assertThat(store.open("1 2 3", ANN, READY).join()).isTrue();
  }

  @Test
  void aNewSkylandsStartsAfreshAndAResetTouchesOnePlayer() {
    store.won(SPIRE, List.of(ANN, BEN), READY).join();
    store.open("1 2 3", ANN, READY).join();
    var next = new JooqLandmarkStore(database, new UUID(1, 2));
    assertThat(next.rests().join()).isEmpty();
    assertThat(next.take(SPIRE, ANN).join()).isEqualTo(Owed.NOTHING);
    assertThat(next.open("1 2 3", ANN, READY).join()).isTrue();

    store.reset(ANN).join();
    assertThat(store.take(SPIRE, ANN).join()).isEqualTo(Owed.NOTHING);
    assertThat(store.open("1 2 3", ANN, READY).join()).isTrue();
    assertThat(store.take(SPIRE, BEN).join()).isEqualTo(new Owed(1, 0));
  }
}
