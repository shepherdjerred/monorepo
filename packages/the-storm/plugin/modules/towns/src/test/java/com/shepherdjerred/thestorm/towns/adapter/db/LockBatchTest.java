package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.Clocks;
import com.shepherdjerred.thestorm.towns.app.LockBook;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockPolicy;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.lock.LockType;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class LockBatchTest {
  private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");
  private static final Instant END = NOW.plusSeconds(1800);
  private static final Lock LEFT =
      chest(1).withBlock(new BlockPos("world", 2, 64, 0)).withTrust(MEMBER, LockGrant.USE);
  private static final Lock RIGHT = chest(3);
  @TempDir Path directory;
  private StormDatabase db;
  private JooqLocksStore store;
  private LockService service;

  private static Lock chest(int x) {
    return Lock.of(
            UUID.randomUUID(),
            OWNER,
            Set.of(new BlockPos("world", x, 64, 0)),
            Lock.Options.TOWN_AND_FRIENDS)
        .withSharing(
            LockSharing.DEFAULT.town(Optional.of(TOWN_A), true).at(LockSharing.Shape.CHEST));
  }

  private static LockBatch invite(List<Lock> selected) {
    return LockBatch.plan(
        OWNER, selected, true, lock -> lock.withTrust(NOMAD, LockGrant.MANAGE, Optional.of(END)));
  }

  @BeforeEach
  void open() throws Exception {
    db = StormDatabase.open(directory.resolve("batch.db"));
    db.migrate("towns", LockBatchTest.class.getClassLoader());
    store = new JooqLocksStore(db);
    service =
        new LockService(
            new LockBook(),
            store,
            new LockPolicy(12, true),
            new Clocks(
                InstantSource.fixed(NOW),
                new SplittableRandom(7),
                Runnable::run,
                failure -> {
                  throw new AssertionError(failure);
                }));
    await(store.saveAll(List.of(LEFT, RIGHT)));
    service.book().reload(await(store.loadAll()));
  }

  @AfterEach
  void close() {
    db.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }

  @Test
  void filtersBulkAndCountsTheWholeDoubleChestOnce() {
    var archive =
        new Lock(
            UUID.randomUUID(),
            OWNER,
            chest(7).blocks(),
            Map.of(),
            Lock.Options.NONE,
            new Lock.Restoration(UUID.randomUUID(), "parcel:archive", Map.of(OWNER, "Original")),
            com.shepherdjerred.thestorm.towns.domain.lock.LockSharing.DEFAULT);
    var batch =
        invite(
            List.of(
                LEFT,
                LEFT,
                RIGHT,
                chest(4).onlyMe(),
                chest(5).ownedBy(MEMBER),
                chest(6).withType(LockType.DONATION, ""),
                archive,
                chest(8).withTrust(NOMAD, LockGrant.MANAGE, Optional.of(END))));
    assertThat(batch.edits()).hasSize(2);
    assertThat(batch.skipped()).isEqualTo(4);
    assertThat(batch.unchanged()).isEqualTo(1);
    assertThat(batch.edits().getFirst().after().trusted()).containsEntry(MEMBER, LockGrant.USE);
  }

  @Test
  void rejectsWrongActorsAndStaleSelectionsThenRestoresOnlyUnchangedGrants() throws Exception {
    var batch = invite(List.of(LEFT, RIGHT));
    var writer = service.batches();
    assertThat(await(writer.apply(MEMBER, batch))).isFalse();
    service.book().put(LEFT.onlyMe());
    assertThat(await(writer.apply(OWNER, batch))).isFalse();
    service.book().put(LEFT.touched(NOW));
    assertThat(await(writer.apply(OWNER, batch))).isTrue();
    assertThat(await(writer.apply(OWNER, batch))).isFalse();
    var after = await(store.loadAll());
    assertThat(after)
        .allSatisfy(lock -> {
          assertThat(lock.trusted()).containsEntry(NOMAD, LockGrant.MANAGE);
          assertThat(lock.sharing().expiries()).containsEntry(NOMAD, END);
          assertThat(lock.sharing().shape()).isEqualTo(LockSharing.Shape.CHEST);
          assertThat(lock.sharedWith(TOWN_A)).isTrue();
        });
    service.book().reload(after);
    service.book().put(RIGHT.onlyMe());
    var undo = batch.undo(service.book()::byId);
    assertThat(undo.skipped()).isOne();
    assertThat(await(writer.apply(OWNER, undo))).isTrue();
    assertThat(service.book().byId(LEFT.id())).contains(LEFT.touched(NOW));
    assertThat(service.book().byId(RIGHT.id())).contains(RIGHT.onlyMe());
  }

  @Test
  void failedSecondWriteLeavesStorageAndLiveBookIntactAndReleasesReservations() throws Exception {
    var batch = invite(List.of(LEFT, RIGHT));
    var sql =
        "CREATE TRIGGER fail_second BEFORE UPDATE ON towns_lock WHEN OLD.id='%s' BEGIN SELECT RAISE(ABORT,'second write'); END"
            .formatted(RIGHT.id());
    await(db.write(dsl -> dsl.execute(sql)));
    assertThatThrownBy(() -> await(service.batches().apply(OWNER, batch)))
        .hasStackTraceContaining("second write");
    assertThat(service.book().all()).containsExactlyInAnyOrder(LEFT, RIGHT);
    assertThat(await(store.loadAll())).containsExactlyInAnyOrder(LEFT, RIGHT);
    assertThat(service.isSettling()).isFalse();
    await(db.write(dsl -> dsl.execute("DROP TRIGGER fail_second")));
    assertThat(await(service.batches().apply(OWNER, batch))).isTrue();
  }
}
