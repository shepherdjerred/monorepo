package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class StaffLandStoreTest {
  @TempDir Path directory;

  @Test
  void staffRemovalRollsBackTheWholeSquareIfAnOwnerDiffers() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("towns.db"))) {
      db.migrate("towns", StaffLandStoreTest.class.getClassLoader());
      var store = new JooqTownsStore(db, InstantSource.system());
      await(store.createTown(Fixtures.townA()));
      await(store.createTown(Fixtures.townB()));
      var first = claim(TOWN_A, 0, 0, ClaimFlag.PVP);
      var second = claim(TOWN_B, 1, 0);
      await(store.addClaim(first, FOUNDED));
      await(store.addClaim(second, FOUNDED));

      assertThatThrownBy(() -> await(store.removeClaims(List.of(first, claim(TOWN_A, 1, 0)))))
          .isInstanceOf(ExecutionException.class);
      assertThat(await(store.loadAll()).claims()).containsExactlyInAnyOrder(first, second);

      await(store.removeClaims(List.of(first)));
      assertThat(await(store.loadAll()).claims()).containsExactly(second);
    }
  }

  private static <T> T await(CompletableFuture<T> operation) throws Exception {
    return operation.get(10, TimeUnit.SECONDS);
  }
}
