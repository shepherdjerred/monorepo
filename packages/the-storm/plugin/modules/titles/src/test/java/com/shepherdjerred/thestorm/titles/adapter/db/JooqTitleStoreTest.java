package com.shepherdjerred.thestorm.titles.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.jooq.exception.DataAccessException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTitleStoreTest {

  @Test
  void grantRecordsTheFirstUnlockAndResetClearsBoth(@TempDir Path dir) throws Exception {
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      db.migrate("titles", getClass().getClassLoader());
      var store = new JooqTitleStore(db);
      var player = UUID.randomUUID();
      var first = Instant.parse("2026-01-01T00:00:00Z");
      var later = first.plusSeconds(60);

      var grant =
          store.grant(
              player, "city-guard", "quest:ready-for-battle", new TitleUnlock(first, false));
      var replay = store.grant(player, "city-guard", "retry", new TitleUnlock(later, true));
      assertThat(grant.get(5, TimeUnit.SECONDS)).isTrue();
      assertThat(replay.get(5, TimeUnit.SECONDS)).isFalse();
      assertThat(store.granted(player).get(5, TimeUnit.SECONDS)).containsExactly("city-guard");
      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS))
          .containsEntry("city-guard", new TitleUnlock(first, false));

      store.reset(player).get(5, TimeUnit.SECONDS);
      assertThat(store.granted(player).get(5, TimeUnit.SECONDS)).isEmpty();
      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS)).isEmpty();
    }
  }

  @Test
  void failedFirstUnlockRollsBackTheGrant(@TempDir Path dir) throws Exception {
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      db.migrate("titles", getClass().getClassLoader());
      var store = new JooqTitleStore(db);
      var player = UUID.randomUUID();
      db.write(dsl ->
              dsl.execute(
                  """
                  CREATE TRIGGER fail_unlock BEFORE INSERT ON titles_unlocks
                  BEGIN
                    SELECT RAISE(ABORT, 'unlock storage failed');
                  END;
                  """))
          .get(5, TimeUnit.SECONDS);

      assertThatThrownBy(() ->
              store
                  .grant(
                      player,
                      "city-guard",
                      "quest:ready-for-battle",
                      new TitleUnlock(Instant.EPOCH, false))
                  .get(5, TimeUnit.SECONDS))
          .hasCauseInstanceOf(DataAccessException.class);
      assertThat(store.granted(player).get(5, TimeUnit.SECONDS)).isEmpty();
      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS)).isEmpty();
    }
  }

  @Test
  void absentDefaultsToNewcomerAndSupportsSetClearAndReset(@TempDir Path dir) throws Exception {
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      db.migrate("titles", getClass().getClassLoader());
      var store = new JooqTitleStore(db);
      var player = UUID.randomUUID();

      assertThat(store.equipped(player).get(5, TimeUnit.SECONDS)).contains(TitleCatalog.DEFAULT_ID);

      store.setEquipped(player, "mining_master").get(5, TimeUnit.SECONDS);
      assertThat(store.equipped(player).get(5, TimeUnit.SECONDS)).contains("mining_master");

      store.setEquipped(player, null).get(5, TimeUnit.SECONDS);
      assertThat(store.equipped(player).get(5, TimeUnit.SECONDS)).isEmpty();

      store.reset(player).get(5, TimeUnit.SECONDS);
      assertThat(store.equipped(player).get(5, TimeUnit.SECONDS)).contains(TitleCatalog.DEFAULT_ID);
    }
  }

  @Test
  void unlocksKeepTheirFirstRecordAndResetClearsThem(@TempDir Path dir) throws Exception {
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      db.migrate("titles", getClass().getClassLoader());
      var store = new JooqTitleStore(db);
      var player = UUID.randomUUID();
      var other = UUID.randomUUID();
      var first = Instant.parse("2026-01-01T00:00:00Z");
      var later = Instant.parse("2026-02-01T00:00:00Z");

      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS)).isEmpty();
      store.recordUnlocks(player, Set.of(), first, false).get(5, TimeUnit.SECONDS);
      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS)).isEmpty();

      store
          .recordUnlocks(player, Set.of("newcomer", "traveler"), first, true)
          .get(5, TimeUnit.SECONDS);
      store
          .recordUnlocks(player, Set.of("traveler", "veteran"), later, false)
          .get(5, TimeUnit.SECONDS);
      store.recordUnlocks(other, Set.of("newcomer"), later, false).get(5, TimeUnit.SECONDS);

      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS))
          .containsOnly(
              java.util.Map.entry("newcomer", new TitleUnlock(first, true)),
              java.util.Map.entry("traveler", new TitleUnlock(first, true)),
              java.util.Map.entry("veteran", new TitleUnlock(later, false)));

      store.setEquipped(player, "veteran").get(5, TimeUnit.SECONDS);
      store.reset(player).get(5, TimeUnit.SECONDS);
      assertThat(store.unlocks(player).get(5, TimeUnit.SECONDS)).isEmpty();
      assertThat(store.equipped(player).get(5, TimeUnit.SECONDS)).contains(TitleCatalog.DEFAULT_ID);
      assertThat(store.unlocks(other).get(5, TimeUnit.SECONDS)).containsOnlyKeys("newcomer");
    }
  }
}
