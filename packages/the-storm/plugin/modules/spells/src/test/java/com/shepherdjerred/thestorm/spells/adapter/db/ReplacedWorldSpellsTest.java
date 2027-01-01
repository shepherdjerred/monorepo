package com.shepherdjerred.thestorm.spells.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.spells.domain.Waypoint;
import com.shepherdjerred.thestorm.spells.domain.temporary.BlockKey;
import com.shepherdjerred.thestorm.spells.domain.temporary.TemporaryBlock;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class ReplacedWorldSpellsTest {
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir private Path directory;

  @Test
  void onlyTheReplacedWorldLosesItsMarksAndPendingBlocks() {
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      database.migrate("core", StormDatabase.class.getClassLoader());
      database.migrate("spells", getClass().getClassLoader());
      var store = new JooqSpellStore(database);
      var mark = new Waypoint("minecraft:map2", 1, 70, 1, 0, 0);
      var block = block("minecraft:map2");
      store.saveMark(ALICE, mark).join();
      store.saveMark(BOB, new Waypoint("minecraft:skylands", 1, 90, 1, 0, 0)).join();
      store.saveTemporaryBlocks(List.of(block, block("minecraft:skylands"))).join();

      // Only Skylands is loaded at this start; map2 is missing and keeps everything.
      assertThat(start(database)).isEqualTo(2);
      assertThat(store.marks().join()).containsOnlyKeys(ALICE).containsValue(mark);
      assertThat(store.temporaryBlocks().join()).containsExactly(block);

      store.saveMark(BOB, new Waypoint("minecraft:skylands", 2, 90, 2, 0, 0)).join();
      assertThat(start(database)).isZero();
      assertThat(store.marks().join()).containsOnlyKeys(ALICE, BOB);
    }
  }

  private static int start(StormDatabase database) {
    var generated = new GeneratedWorlds();
    generated.loaded(
        "skylands", new GeneratedWorlds.Generation("isles-v1-1", false, new UUID(1, 1)));
    return new ReplacedWorldData(database, generated)
        .clear("spells", ReplacedWorldSpells::clear)
        .join();
  }

  private static TemporaryBlock block(String world) {
    return new TemporaryBlock(
        new BlockKey(world, 1, 70, 1),
        "minecraft:air",
        "minecraft:ice",
        Instant.ofEpochMilli(1000));
  }
}
