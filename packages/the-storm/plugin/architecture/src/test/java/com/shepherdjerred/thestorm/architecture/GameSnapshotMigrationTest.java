package com.shepherdjerred.thestorm.architecture;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotStore;
import com.shepherdjerred.thestorm.core.snapshot.Vitals;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Types;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Exercises both real historic formats and checks durable ownership after migration. */
final class GameSnapshotMigrationTest {
  private static final List<String> MODES =
      List.of("SURVIVAL", "CREATIVE", "SPECTATOR", "ADVENTURE");

  @TempDir Path directory;

  private enum Game {
    ARENA("arena", "arena", "arena"),
    RWF("rwf", "snd", "scope");

    private final String history;
    private final String owner;
    private final String scopeColumn;

    Game(String history, String owner, String scopeColumn) {
      this.history = history;
      this.owner = owner;
      this.scopeColumn = scopeColumn;
    }

    SnapshotStore snapshots(StormDatabase database) {
      return switch (this) {
        case ARENA -> new com.shepherdjerred.thestorm.arena.adapter.db.JooqSnapshotStore(database);
        case RWF -> new com.shepherdjerred.thestorm.snd.adapter.db.JooqSnapshotStore(database);
      };
    }
  }

  @EnumSource(Game.class)
  @ParameterizedTest
  void historicalSnapshotsRetainTheirVersionAndExplicitModeSemantics(Game game) throws Exception {
    var file = directory.resolve(game.history + ".db");
    try (var connection = DriverManager.getConnection("jdbc:sqlite:" + file)) {
      migrate(connection, game, "V1__" + game.history + ".sql");
      if (game == Game.ARENA) migrate(connection, game, "V2__restored_snapshots.sql");
      seedHistoricalBodies(connection, game);
      upgrade(connection, game);
      assertOwnership(connection, game);
    }
    try (var database = StormDatabase.open(file)) {
      var snapshots = game.snapshots(database).loadAll().join();
      assertThat(snapshots).hasSize(3);
      assertThat(snapshots)
          .extracting(Snapshot::vitals)
          .containsExactlyInAnyOrder(
              new Vitals(new Vitals.Condition(20, 20, 5, 0), "SURVIVAL"),
              new Vitals(new Vitals.Condition(20, 20, 5, 0), "CREATIVE"),
              new Vitals(new Vitals.Condition(20, 20, 5, 0), "SPECTATOR"));
      assertThat(snapshots)
          .allSatisfy(snapshot -> {
            assertThat(snapshot.vitals().formatVersion()).isEqualTo(1);
            assertThat(snapshot.vitals().maximumNoDamageTicks()).isEqualTo(20);
            assertThat(snapshot.state()).isEmpty();
          });
    }
  }

  private static void seedHistoricalBodies(Connection connection, Game game) throws SQLException {
    var sql =
        """
        INSERT INTO %s_snapshots
        (player, %s, world, x, y, z, yaw, pitch, health, food, saturation, exhaustion,
         game_mode, level, progress, total_experience, inventory, taken_at, restored_at)
        VALUES (?, 'rwf', 'world', 0, 64, 0, 0, 0, 20, 20, 5, 0, ?, 7, 0, 0, ?, 1, ?)
        """
            .formatted(game.history, game.scopeColumn);
    try (var insert = connection.prepareStatement(sql)) {
      for (var i = 0; i < MODES.size(); i++) {
        insert.setString(1, player(i + 1));
        insert.setString(2, MODES.get(i));
        insert.setBytes(3, new byte[] {1, 2, 3});
        if (i == 3) insert.setLong(4, 2);
        else insert.setNull(4, Types.BIGINT);
        insert.executeUpdate();
      }
    }
  }

  private static void upgrade(Connection connection, Game game) throws IOException, SQLException {
    if (game == Game.ARENA) {
      migrate(connection, game, "V6__snapshot_flight_and_immunity.sql");
      migrate(connection, game, "V9__survival_state.sql");
    } else {
      migrate(connection, game, "V5__snapshot_flight_and_immunity.sql");
      try (var statement = connection.createStatement()) {
        statement.execute("ALTER TABLE rwf_snapshots RENAME TO snd_snapshots");
        statement.execute("ALTER TABLE rwf_snapshot_effects RENAME TO snd_snapshot_effects");
      }
      migrate(connection, game, "V10__survival_state.sql");
    }
  }

  private static void assertOwnership(Connection connection, Game game) throws SQLException {
    try (var statement = connection.createStatement();
        var rows =
            statement.executeQuery(
                "SELECT player, mode FROM storm_snapshot_owner ORDER BY player")) {
      for (var index = 1; index <= 3; index++) {
        assertThat(rows.next()).isTrue();
        assertThat(rows.getString("player")).isEqualTo(player(index));
        assertThat(rows.getString("mode")).isEqualTo(game.owner);
      }
      assertThat(rows.next()).isFalse();
    }
  }

  private static String player(int index) {
    return new UUID(0, index).toString();
  }

  private static void migrate(Connection connection, Game game, String migration)
      throws IOException, SQLException {
    var path = "/db/migration/" + game.history + "/" + migration;
    try (var resource = GameSnapshotMigrationTest.class.getResourceAsStream(path)) {
      if (resource == null) throw new IllegalStateException("Missing historical migration " + path);
      var sql =
          new String(resource.readAllBytes(), StandardCharsets.UTF_8).replaceAll("(?m)--.*$", "");
      try (var statement = connection.createStatement()) {
        for (var command : Pattern.compile(";").splitAsStream(sql).toList()) {
          if (!command.isBlank()) statement.execute(command);
        }
      }
    }
  }
}
