package com.shepherdjerred.thestorm.skylands.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skylands.adapter.db.JooqBossKillStore;
import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Against the real table, because what matters is what the next start of the server knows. */
final class BossKillsTest {
  private final UUID alice = UUID.randomUUID();
  private final UUID bob = UUID.randomUUID();
  @TempDir private Path directory;
  private StormDatabase database;
  private BossKills kills;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("skylands", getClass().getClassLoader());
    kills = started();
  }

  @AfterEach
  void close() {
    database.close();
  }

  private BossKills started() {
    return new BossKills(new JooqBossKillStore(database), () -> Instant.EPOCH);
  }

  @Test
  void answersNothingUntilTheStoredKillsAreRead() throws Exception {
    assertThat(kills.missing(alice)).isEmpty();
    kills.load().get(5, TimeUnit.SECONDS);
    assertThat(kills.missing(alice)).contains(Set.of(EntryBoss.values()));
  }

  @Test
  void aKillCreditedBeforeTheReadSurvivesIt() throws Exception {
    kills.credit(alice, EntryBoss.WITHER).get(5, TimeUnit.SECONDS);
    kills.load().get(5, TimeUnit.SECONDS);
    assertThat(kills.missing(alice)).contains(Set.of(EntryBoss.ENDER_DRAGON));
  }

  @Test
  void creditsAreKeptForTheNextStartAndRepeatingOneIsHarmless() throws Exception {
    kills.credit(alice, EntryBoss.WITHER).get(5, TimeUnit.SECONDS);
    kills.credit(alice, EntryBoss.ENDER_DRAGON).get(5, TimeUnit.SECONDS);
    started().credit(alice, EntryBoss.WITHER).get(5, TimeUnit.SECONDS);

    var next = started();
    next.load().get(5, TimeUnit.SECONDS);
    assertThat(next.missing(alice)).contains(Set.of());
    assertThat(next.missing(bob)).contains(Set.of(EntryBoss.values()));
  }

  @Test
  void aResetAccountStartsAgain() throws Exception {
    kills.credit(alice, EntryBoss.WITHER).get(5, TimeUnit.SECONDS);
    kills.credit(bob, EntryBoss.WITHER).get(5, TimeUnit.SECONDS);
    kills.load().get(5, TimeUnit.SECONDS);
    kills.reset(alice).get(5, TimeUnit.SECONDS);
    assertThat(kills.missing(alice)).contains(Set.of(EntryBoss.values()));

    var next = started();
    next.load().get(5, TimeUnit.SECONDS);
    assertThat(next.missing(alice)).contains(Set.of(EntryBoss.values()));
    assertThat(next.missing(bob)).contains(Set.of(EntryBoss.ENDER_DRAGON));
  }
}
