package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_VISITOR;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_WEEK_VISITORS;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead.Week;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.jooq.Table;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTownVisitsTest {

  private static final LocalDate FIRST = LocalDate.of(2026, 11, 30);
  private static final LocalDate SECOND = LocalDate.of(2026, 12, 7);
  private static final LocalDate THIRD = LocalDate.of(2026, 12, 14);
  private static final Instant STARTED = Instant.parse("2026-12-02T18:00:00Z");
  private static final Instant LATER = Instant.parse("2026-12-14T09:00:00Z");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqTownVisits visits;

  @BeforeEach
  void open() throws Exception {
    database = StormDatabase.open(directory.resolve("visits.db"));
    database.migrate("towns", JooqTownVisitsTest.class.getClassLoader());
    var towns = new JooqTownsStore(database, InstantSource.system());
    await(towns.createTown(Fixtures.townA()));
    await(towns.createTown(Fixtures.townB()));
    visits = new JooqTownVisits(database);
    await(visits.finishBefore(FIRST, STARTED));
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void aFinishedWeekKeepsTheNumberAndForgetsWhoCame() throws Exception {
    await(visits.record(FIRST, visitors(Fixtures.TOWN_A, 5)));
    await(visits.record(FIRST, visitors(Fixtures.TOWN_A, 6)));
    await(visits.record(FIRST, visitors(Fixtures.TOWN_B, 4)));
    await(visits.record(SECOND, visitors(Fixtures.TOWN_B, 2)));
    assertThat(await(visits.finishedWeeks()).weeks()).isEmpty();

    await(visits.finishBefore(SECOND, LATER));

    var counted = await(visits.finishedWeeks());
    assertThat(counted.since()).isEqualTo(STARTED);
    assertThat(counted.weeks()).containsExactly(new Week(FIRST, Map.of(Fixtures.TOWN_A, 6)));
    assertThat(rows(TOWNS_VISITOR)).isEqualTo(2);
    assertThat(rows(TOWNS_WEEK_VISITORS)).isEqualTo(1);
  }

  @Test
  void aWeekWithoutEnoughVisitorsIsStillFinished() throws Exception {
    await(visits.finishBefore(THIRD, LATER));
    await(visits.finishBefore(THIRD, LATER));

    assertThat(await(visits.finishedWeeks()).weeks())
        .containsExactly(new Week(FIRST, Map.of()), new Week(SECOND, Map.of()));
  }

  @Test
  void finishingAWeekTwiceKeepsTheLargerNumberAndStillForgetsWhoCame() throws Exception {
    for (int count : new int[] {6, 5, 7}) {
      await(visits.record(FIRST, visitors(Fixtures.TOWN_A, count)));
      await(visits.finishBefore(SECOND, LATER));
      assertThat(rows(TOWNS_VISITOR)).isZero();
      assertThat(await(visits.finishedWeeks()).weeks())
          .containsExactly(new Week(FIRST, Map.of(Fixtures.TOWN_A, Math.max(6, count))));
    }
  }

  @Test
  void aTownDeletedSinceItsVisitIsLeftOut() throws Exception {
    await(visits.record(FIRST, visitors(new UUID(9, 9), 5)));
    await(visits.record(FIRST, visitors(Fixtures.TOWN_A, 5)));
    await(visits.finishBefore(SECOND, LATER));

    assertThat(await(visits.finishedWeeks()).weeks())
        .containsExactly(new Week(FIRST, Map.of(Fixtures.TOWN_A, 5)));
  }

  @Test
  void deletingATownRemovesItsVisits() throws Exception {
    await(visits.record(FIRST, visitors(Fixtures.TOWN_A, 5)));
    await(visits.finishBefore(SECOND, LATER));
    await(visits.record(SECOND, visitors(Fixtures.TOWN_A, 5)));
    await(new JooqPlayerReset(database).reset(Fixtures.OWNER));

    assertThat(await(visits.finishedWeeks()).weeks()).containsExactly(new Week(FIRST, Map.of()));
    assertThat(rows(TOWNS_VISITOR)).isZero();
  }

  @Test
  void aResetPlayerIsNoLongerAVisitor() throws Exception {
    await(visits.record(FIRST, visitors(Fixtures.TOWN_A, 6)));
    await(new JooqPlayerReset(database).reset(visitor(0)));
    await(visits.finishBefore(SECOND, LATER));

    assertThat(await(visits.finishedWeeks()).weeks())
        .containsExactly(new Week(FIRST, Map.of(Fixtures.TOWN_A, 5)));
  }

  private int rows(Table<?> table) throws Exception {
    return await(database.read(dsl -> dsl.fetchCount(table)));
  }

  private static Set<TownVisit> visitors(UUID town, int count) {
    return IntStream.range(0, count)
        .mapToObj(index -> new TownVisit(town, visitor(index)))
        .collect(Collectors.toUnmodifiableSet());
  }

  private static UUID visitor(int index) {
    return new UUID(7, index);
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }
}
