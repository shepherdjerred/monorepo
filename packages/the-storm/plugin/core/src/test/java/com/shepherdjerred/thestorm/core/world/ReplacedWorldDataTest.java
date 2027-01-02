package com.shepherdjerred.thestorm.core.world;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds.Generation;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class ReplacedWorldDataTest {
  private static final Generation ORIGINAL = new Generation("layered-v1-0", true);
  private static final Generation FIRST = new Generation("isles-v1-1", false);
  private static final Generation SECOND = new Generation("isles-v1-2", false);

  @TempDir private Path directory;
  private StormDatabase database;

  @BeforeEach
  void setUp() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("core", StormDatabase.class.getClassLoader());
    database
        .write(sql -> sql.execute("create table places (world text not null, name text not null)"))
        .join();
  }

  @AfterEach
  void tearDown() {
    database.close();
  }

  private void save(String world) {
    var _ = database.write(sql -> sql.execute("insert into places values (?, 'a')", world)).join();
  }

  /** One server start with this generation of Skylands loaded. */
  private int start(Generation generation) {
    var worlds = new GeneratedWorlds();
    worlds.loaded("skylands", generation);
    return new ReplacedWorldData(database, worlds)
        .clear("test", (sql, world) -> sql.execute("delete from places where world = ?", world))
        .join();
  }

  private int places() {
    return database.read(sql -> sql.fetchCount(sql.selectFrom("places"))).join();
  }

  @Test
  void clearsOncePerReplacementAndOnlyTheReplacedWorld() {
    save("skylands");
    save("frontier");
    assertThat(start(ORIGINAL)).isZero();
    assertThat(start(FIRST)).isOne();
    save("skylands");
    assertThat(start(FIRST)).isZero();
    assertThat(places()).isEqualTo(2);
    assertThat(start(SECOND)).isOne();
    assertThat(places()).isOne();
  }

  @Test
  void aReplacementThatIsTheFirstGenerationEverSeenStillClears() {
    save("skylands");
    assertThat(start(FIRST)).isOne();
  }

  @Test
  void aFailedClearingIsTriedAgain() {
    save("skylands");
    var worlds = new GeneratedWorlds();
    worlds.loaded("skylands", FIRST);
    var failing =
        new ReplacedWorldData(database, worlds)
            .clear(
                "test",
                (sql, world) -> {
                  sql.execute("delete from places");
                  throw new IllegalStateException("disk full");
                });
    assertThatThrownBy(failing::join).hasRootCauseMessage("disk full");
    assertThat(places()).isOne();
    assertThat(start(FIRST)).isOne();
  }

  @Test
  void aWorldThatIsMissingKeepsItsPlaces() {
    save("skylands");
    var worlds = new GeneratedWorlds();
    worlds.missing("skylands");
    var cleared =
        new ReplacedWorldData(database, worlds)
            .clear("test", (sql, world) -> sql.execute("delete from places"));
    assertThat(cleared.join()).isZero();
    assertThat(places()).isOne();
  }
}
