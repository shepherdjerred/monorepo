package com.shepherdjerred.thestorm.returning.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqLegacyGrantsTest {

  private static final Instant AT = Instant.parse("2026-12-01T12:00:00Z");

  @Test
  void savesListsAndRevokesGrants(@TempDir Path directory) throws Exception {
    try (var database = StormDatabase.open(directory.resolve("returning.db"))) {
      database.migrate("returning", getClass().getClassLoader());
      var store = new JooqLegacyGrants(database);
      var alice = UUID.randomUUID();
      var bob = UUID.randomUUID();
      var withReason =
          new LegacyGrant(alice, "Alice", Optional.of("2014 forum post"), "console", AT);
      var withoutReason = new LegacyGrant(bob, "Bob", Optional.empty(), alice.toString(), AT);

      assertThat(store.grant(withReason).get(5, TimeUnit.SECONDS)).isTrue();
      assertThat(store.grant(withoutReason).get(5, TimeUnit.SECONDS)).isTrue();
      assertThat(store.all().get(5, TimeUnit.SECONDS))
          .containsExactlyInAnyOrder(withReason, withoutReason);

      var replacement = new LegacyGrant(alice, "Alice2", Optional.empty(), "console", AT);
      assertThat(store.grant(replacement).get(5, TimeUnit.SECONDS)).isFalse();
      assertThat(store.all().get(5, TimeUnit.SECONDS)).contains(withReason);

      assertThat(store.revoke(alice).get(5, TimeUnit.SECONDS)).isTrue();
      assertThat(store.revoke(alice).get(5, TimeUnit.SECONDS)).isFalse();
      assertThat(store.all().get(5, TimeUnit.SECONDS)).containsExactly(withoutReason);
    }
  }
}
