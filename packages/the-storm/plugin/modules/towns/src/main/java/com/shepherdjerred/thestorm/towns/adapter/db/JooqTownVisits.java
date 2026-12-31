package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_TOWN;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_VISITOR;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_VISIT_PROGRESS;
import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_WEEK_VISITORS;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.excluded;
import static org.jooq.impl.DSL.greatest;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownVisitStore;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead;
import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Town visits in SQLite. Weeks are stored as their Monday, such as {@code 2026-11-30}. */
public final class JooqTownVisits implements TownVisitStore, TownVisitsRead {

  private static final int ONLY_ROW = 1;

  private final StormDatabase database;

  public JooqTownVisits(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Void> record(LocalDate week, Set<TownVisit> visits) {
    var saved = Set.copyOf(visits);
    return database
        .write(dsl -> {
          // A town can be deleted after its visitor was seen.
          var towns =
              new HashSet<>(dsl.select(TOWNS_TOWN.ID).from(TOWNS_TOWN).fetch(TOWNS_TOWN.ID));
          for (var visit : saved) {
            if (towns.contains(visit.town().toString())) {
              dsl.insertInto(TOWNS_VISITOR)
                  .set(TOWNS_VISITOR.TOWN_ID, visit.town().toString())
                  .set(TOWNS_VISITOR.WEEK_START, week.toString())
                  .set(TOWNS_VISITOR.PLAYER_ID, visit.visitor().toString())
                  .onConflictDoNothing()
                  .execute();
            }
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> finishBefore(LocalDate week, Instant now) {
    var open = week.toString();
    return database
        .write(dsl -> {
          dsl.insertInto(TOWNS_WEEK_VISITORS)
              .columns(
                  TOWNS_WEEK_VISITORS.TOWN_ID,
                  TOWNS_WEEK_VISITORS.WEEK_START,
                  TOWNS_WEEK_VISITORS.VISITORS)
              .select(
                  dsl.select(TOWNS_VISITOR.TOWN_ID, TOWNS_VISITOR.WEEK_START, count())
                      .from(TOWNS_VISITOR)
                      .where(TOWNS_VISITOR.WEEK_START.lt(open))
                      .groupBy(TOWNS_VISITOR.TOWN_ID, TOWNS_VISITOR.WEEK_START)
                      .having(count().ge(TownVisit.MIN_VISITORS)))
              // A clock set back or a restored database can finish a week twice. Failing here would
              // keep the names, so keep the larger number instead.
              .onConflict(TOWNS_WEEK_VISITORS.TOWN_ID, TOWNS_WEEK_VISITORS.WEEK_START)
              .doUpdate()
              .set(
                  TOWNS_WEEK_VISITORS.VISITORS,
                  greatest(TOWNS_WEEK_VISITORS.VISITORS, excluded(TOWNS_WEEK_VISITORS.VISITORS)))
              .execute();
          dsl.deleteFrom(TOWNS_VISITOR).where(TOWNS_VISITOR.WEEK_START.lt(open)).execute();
          dsl.insertInto(TOWNS_VISIT_PROGRESS)
              .set(TOWNS_VISIT_PROGRESS.ID, ONLY_ROW)
              .set(TOWNS_VISIT_PROGRESS.STARTED_AT, now.toEpochMilli())
              .set(TOWNS_VISIT_PROGRESS.OPEN_WEEK, open)
              .onConflict(TOWNS_VISIT_PROGRESS.ID)
              .doUpdate()
              .set(TOWNS_VISIT_PROGRESS.OPEN_WEEK, open)
              .execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Visits> finishedWeeks() {
    return database.read(dsl -> {
      var progress = dsl.selectFrom(TOWNS_VISIT_PROGRESS).fetchOne();
      if (progress == null) {
        return new Visits(Instant.EPOCH, List.of());
      }
      var since = Instant.ofEpochMilli(progress.getStartedAt());
      var counted = readCounts(dsl);
      var weeks = new ArrayList<Week>();
      var open = LocalDate.parse(progress.getOpenWeek());
      for (var week = TownVisit.weekOf(since); week.isBefore(open); week = week.plusWeeks(1)) {
        weeks.add(new Week(week, counted.getOrDefault(week, Map.of())));
      }
      return new Visits(since, weeks);
    });
  }

  private static Map<LocalDate, Map<UUID, Integer>> readCounts(DSLContext dsl) {
    var counts = new HashMap<LocalDate, Map<UUID, Integer>>();
    for (var row : dsl.selectFrom(TOWNS_WEEK_VISITORS).fetch()) {
      counts
          .computeIfAbsent(LocalDate.parse(row.getWeekStart()), ignored -> new HashMap<>())
          .put(UUID.fromString(row.getTownId()), row.getVisitors());
    }
    return counts;
  }
}
