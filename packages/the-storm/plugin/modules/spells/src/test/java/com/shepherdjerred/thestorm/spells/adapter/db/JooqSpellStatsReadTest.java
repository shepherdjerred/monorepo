package com.shepherdjerred.thestorm.spells.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.spells.domain.FocusKey;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSpellStatsReadTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir Path directory;
  private StormDatabase database;
  private JooqSpellStore store;
  private JooqSpellStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("spells.db"));
    database.migrate("spells", getClass().getClassLoader());
    store = new JooqSpellStore(database);
    stats = new JooqSpellStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void countsDistinctBoundFociPerPlayer() {
    assertThat(stats.focusCount(ALICE).join()).isZero();

    store.saveFocus(new FocusKey(ALICE, SpellKind.WALL), 1L).join();
    store.saveFocus(new FocusKey(ALICE, SpellKind.WALL), 2L).join();
    store.saveFocus(new FocusKey(ALICE, SpellKind.BLINK), 1L).join();
    store.saveFocus(new FocusKey(BOB, SpellKind.WALL), 1L).join();

    assertThat(stats.focusCount(ALICE).join()).isEqualTo(2);
    assertThat(stats.focusCount(BOB).join()).isEqualTo(1);
  }
}
