package com.shepherdjerred.thestorm.discord.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.discord.DiscordModule;
import com.shepherdjerred.thestorm.discord.app.HostWelcomeRecord;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqHostWelcomeStoreTest {

  @Test
  void persistsUpdatesExtendsListsRecentAndResets(@TempDir Path temp) throws Exception {
    try (var db = StormDatabase.open(temp.resolve("test.db"))) {
      db.migrate("discord", DiscordModule.class.getClassLoader());
      var store = new JooqHostWelcomeStore(db);
      var alice = UUID.randomUUID();
      var bob = UUID.randomUUID();
      var t0 = Instant.parse("2026-12-05T20:00:00Z");

      store
          .save(
              new HostWelcomeRecord(
                  alice, "Alice", t0, Optional.empty(), Optional.empty(), t0.plusSeconds(3600)))
          .get(5, TimeUnit.SECONDS);

      var loaded = store.find(alice).get(5, TimeUnit.SECONDS).orElseThrow();
      assertThat(loaded.welcomedAt()).isEmpty();
      assertThat(loaded.playerName()).isEqualTo("Alice");

      store
          .save(
              new HostWelcomeRecord(
                  alice,
                  "Alice",
                  t0,
                  Optional.of(t0.plusSeconds(6)),
                  Optional.of("hey Alice, welcome to the storm!"),
                  t0.plusSeconds(7200)))
          .get(5, TimeUnit.SECONDS);

      store
          .save(
              new HostWelcomeRecord(
                  bob,
                  "Bob",
                  t0.plusSeconds(10),
                  Optional.of(t0.plusSeconds(15)),
                  Optional.of("yo Bob, welcome!"),
                  t0.plusSeconds(7200)))
          .get(5, TimeUnit.SECONDS);

      store.extendWatch(alice, t0.plusSeconds(1000)).get(5, TimeUnit.SECONDS);
      assertThat(store.find(alice).get(5, TimeUnit.SECONDS).orElseThrow().watchUntil())
          .isEqualTo(t0.plusSeconds(7200));

      store.extendWatch(alice, t0.plusSeconds(9000)).get(5, TimeUnit.SECONDS);
      assertThat(store.find(alice).get(5, TimeUnit.SECONDS).orElseThrow().watchUntil())
          .isEqualTo(t0.plusSeconds(9000));

      assertThat(store.recentWelcomes(5).get(5, TimeUnit.SECONDS))
          .containsExactly("yo Bob, welcome!", "hey Alice, welcome to the storm!");

      assertThat(store.activeWatches(t0.plusSeconds(8000)).get(5, TimeUnit.SECONDS))
          .extracting(HostWelcomeRecord::player)
          .containsExactly(alice);

      store.reset(alice).get(5, TimeUnit.SECONDS);
      assertThat(store.find(alice).get(5, TimeUnit.SECONDS)).isEmpty();
    }
  }
}
