package com.shepherdjerred.thestorm.titles.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTitleStoreTest {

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

  @Test
  void customTextIsReplacedClearedAndResetPerPlayer(@TempDir Path dir) throws Exception {
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      db.migrate("titles", getClass().getClassLoader());
      var store = new JooqTitleStore(db);
      var player = UUID.randomUUID();
      var other = UUID.randomUUID();
      var at = Instant.parse("2026-01-01T00:00:00Z");

      assertThat(store.customText(player).get(5, TimeUnit.SECONDS)).isEmpty();
      assertThat(store.clearCustomText(player).get(5, TimeUnit.SECONDS)).isFalse();

      store.setCustomText(player, new CustomTitleText("Old Guard"), at).get(5, TimeUnit.SECONDS);
      store
          .setCustomText(player, new CustomTitleText("Since 2012"), at.plusSeconds(60))
          .get(5, TimeUnit.SECONDS);
      store.setCustomText(other, new CustomTitleText("OG Miner"), at).get(5, TimeUnit.SECONDS);
      assertThat(store.customText(player).get(5, TimeUnit.SECONDS))
          .contains(new CustomTitleText("Since 2012"));
      int setAt =
          db.read(dsl ->
                  dsl.fetchCount(
                      org.jooq.impl.DSL.table("titles_custom"),
                      org.jooq.impl.DSL.field("set_at").eq(at.plusSeconds(60).toEpochMilli())))
              .get(5, TimeUnit.SECONDS);
      assertThat(setAt).isOne();

      assertThat(store.clearCustomText(player).get(5, TimeUnit.SECONDS)).isTrue();
      assertThat(store.customText(player).get(5, TimeUnit.SECONDS)).isEmpty();

      store.setCustomText(player, new CustomTitleText("Back Again"), at).get(5, TimeUnit.SECONDS);
      store.reset(player).get(5, TimeUnit.SECONDS);
      assertThat(store.customText(player).get(5, TimeUnit.SECONDS)).isEmpty();
      assertThat(store.customText(other).get(5, TimeUnit.SECONDS))
          .contains(new CustomTitleText("OG Miner"));
    }
  }
}
