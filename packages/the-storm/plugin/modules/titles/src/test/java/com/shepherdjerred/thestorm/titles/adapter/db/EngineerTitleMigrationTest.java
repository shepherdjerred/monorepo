package com.shepherdjerred.thestorm.titles.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import java.io.InputStream;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** V2 moves an equipped Engineer track title to the Mechanic title of the same tier. */
final class EngineerTitleMigrationTest {

  @Test
  void equippedEngineerTitlesBecomeMechanicTitlesOfTheSameTier(@TempDir Path dir) throws Exception {
    var v1 = dir.resolve("v1/db/migration/titles");
    Files.createDirectories(v1);
    var name = "V1__titles.sql";
    try (InputStream in =
        Objects.requireNonNull(
            EngineerTitleMigrationTest.class.getResourceAsStream("/db/migration/titles/" + name),
            name)) {
      Files.copy(in, v1.resolve(name));
    }
    try (var db = StormDatabase.open(dir.resolve("titles.db"))) {
      try (var loader =
          new URLClassLoader(
              new java.net.URL[] {dir.resolve("v1").toUri().toURL()},
              ClassLoader.getPlatformClassLoader())) {
        db.migrate("titles", loader);
      }
      var tierOne = UUID.randomUUID();
      var tierThree = UUID.randomUUID();
      var tierFive = UUID.randomUUID();
      var other = UUID.randomUUID();
      var cleared = UUID.randomUUID();
      equip(db, tierOne, "engineer_1");
      equip(db, tierThree, "engineer_3");
      equip(db, tierFive, "engineer_5");
      equip(db, other, "mining_master");
      equip(db, cleared, null);

      db.migrate("titles", getClass().getClassLoader());

      var store = new JooqTitleStore(db);
      assertThat(store.equipped(tierOne).get(5, TimeUnit.SECONDS)).contains("mechanic_1");
      assertThat(store.equipped(tierThree).get(5, TimeUnit.SECONDS)).contains("mechanic_3");
      assertThat(store.equipped(tierFive).get(5, TimeUnit.SECONDS)).contains("mechanic_5");
      assertThat(store.equipped(other).get(5, TimeUnit.SECONDS)).contains("mining_master");
      assertThat(store.equipped(cleared).get(5, TimeUnit.SECONDS)).isEmpty();
      var catalog = TitleCatalog.of(List.of());
      for (var id : new String[] {"mechanic_1", "mechanic_3", "mechanic_5"}) {
        assertThat(catalog.byId(id)).as(id).isPresent();
      }
      assertThat(catalog.byId("engineer_1")).isEmpty();
    }
  }

  private static void equip(StormDatabase db, UUID player, @Nullable String titleId)
      throws Exception {
    db.write(dsl ->
            dsl.execute(
                "INSERT INTO titles_equipped (player_id, title_id) VALUES (?, ?)",
                player.toString(),
                titleId))
        .get(5, TimeUnit.SECONDS);
  }
}
