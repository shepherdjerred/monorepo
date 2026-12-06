package com.shepherdjerred.thestorm.titles.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import java.nio.file.Path;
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
}
