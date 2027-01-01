package com.shepherdjerred.thestorm.quests.adapter.db;

import static com.shepherdjerred.thestorm.quests.adapter.db.generated.Tables.QUESTS_PLACED_BLOCK;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Block;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Move;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Position;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqPlacedBlocksTest {

  private static final ComponentLogger LOGGER = ComponentLogger.logger("placed-blocks-test");
  private static final Block ORE = ore(0);

  @TempDir Path directory;

  @Test
  void shutdownDrainsQueuedPlacementAndPistonTransactionsThenStartupRestoresThem() {
    var file = directory.resolve("restart.db");
    try (var database = open(file)) {
      var gate = new CompletableFuture<Void>();
      var _ =
          database.write(dsl -> {
            gate.join();
            return true;
          });
      try {
        var blocks = new JooqPlacedBlocks(database, 4, 0, LOGGER);
        blocks.place(List.of(ORE, ore(1)), 100);
        blocks.move(
            List.of(new Move(ORE, ore(1).position()), new Move(ore(1), ore(2).position())),
            List.of(),
            5);
        blocks.move(
            List.of(new Move(ore(1), ORE.position()), new Move(ore(2), ore(1).position())),
            List.of(),
            6);
        blocks.remove(List.of(ORE.position()));
      } finally {
        gate.complete(null);
      }
      // No barrier: closing the database must commit every accepted update.
    }
    try (var database = open(file)) {
      var blocks = new JooqPlacedBlocks(database, 4, 99, LOGGER);
      assertThat(rows(database)).containsExactly(1);
      var replaced = blocks.broken(ORE, 99);
      var placed = blocks.broken(ore(1), 99);
      var repeated = blocks.broken(ore(1), 99);
      // After startup, credit is immediate even though the deletion is still queued.
      assertThat(placed).isCompletedWithValue(false);
      assertThat(replaced).isCompletedWithValue(true);
      assertThat(repeated).isCompletedWithValue(true);
      assertThat(rows(database)).isEmpty();
    }
  }

  @Test
  void startupAndPeriodicCleanupEnforceCapacityAndExpiryInSqlite() {
    var file = directory.resolve("expiry.db");
    try (var database = open(file)) {
      var blocks = new JooqPlacedBlocks(database, 3, 0, LOGGER);
      blocks.place(List.of(ORE), 100);
      blocks.place(List.of(ore(1)), 150);
      blocks.place(List.of(ore(2)), 200);
      blocks.place(List.of(ore(3)), 250);
      assertThat(rows(database)).containsExactly(1, 2, 3);
    }
    try (var database = open(file)) {
      var blocks = new JooqPlacedBlocks(database, 1, 150, LOGGER);
      assertThat(rows(database)).containsExactly(3);
      blocks.expire(249);
      assertThat(rows(database)).containsExactly(3);
      blocks.expire(250);
      assertThat(rows(database)).isEmpty();
    }
  }

  private StormDatabase open(Path file) {
    var database = StormDatabase.open(file);
    database.migrate("quests", getClass().getClassLoader());
    return database;
  }

  private static List<Integer> rows(StormDatabase database) {
    return database
        .read(dsl ->
            dsl.select(QUESTS_PLACED_BLOCK.X)
                .from(QUESTS_PLACED_BLOCK)
                .orderBy(QUESTS_PLACED_BLOCK.SEQUENCE)
                .fetch(QUESTS_PLACED_BLOCK.X))
        .join();
  }

  private static Block ore(int x) {
    return new Block(new Position("overworld", x, 64, 0), "IRON_ORE");
  }
}
