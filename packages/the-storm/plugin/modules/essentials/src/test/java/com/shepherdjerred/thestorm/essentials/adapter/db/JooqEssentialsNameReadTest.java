package com.shepherdjerred.thestorm.essentials.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore.KnownPlayer;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqEssentialsNameReadTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final Instant SEEN = Instant.parse("2026-10-05T12:00:00Z");

  @Test
  void recordedNamesCarryWhenThePlayerWasLastSeen(@TempDir Path directory) {
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      database.migrate("essentials", getClass().getClassLoader());
      var players = new JooqPlayerStore(database);
      players.recordJoin(new KnownPlayer(ALICE, "Alice", SEEN), Optional.empty()).join();
      players.recordJoin(new KnownPlayer(BOB, " ", SEEN), Optional.empty()).join();

      assertThat(new JooqEssentialsNameRead(database).recordedNames().join())
          .containsExactlyInAnyOrder(
              new RecordedName(ALICE, "Alice", SEEN), new RecordedName(BOB, " ", SEEN));
    }
  }
}
