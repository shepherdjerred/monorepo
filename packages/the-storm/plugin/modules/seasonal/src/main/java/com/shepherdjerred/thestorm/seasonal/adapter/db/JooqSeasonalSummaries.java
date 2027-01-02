package com.shepherdjerred.thestorm.seasonal.adapter.db;

import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_DOOR_VISITS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_HUNT_FINDS;
import static com.shepherdjerred.thestorm.seasonal.adapter.db.generated.Tables.SEASONAL_TALLIES;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.ActivitySummary;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.Board;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.CurrencyExpiration;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.Leader;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore.Played;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** Package-private jOOQ queries for seasonal activity summaries and currency expiration records. */
final class JooqSeasonalSummaries {

  private JooqSeasonalSummaries() {}

  static Set<Integer> visitedDoors(DSLContext dsl, UUID player, ActivityRef ref, String period) {
    return Set.copyOf(
        dsl.select(SEASONAL_DOOR_VISITS.DOOR)
            .from(SEASONAL_DOOR_VISITS)
            .where(doorRows(ref))
            .and(SEASONAL_DOOR_VISITS.PLAYER_ID.eq(player.toString()))
            .and(SEASONAL_DOOR_VISITS.PERIOD.eq(period))
            .fetch(SEASONAL_DOOR_VISITS.DOOR));
  }

  static List<Leader> leaders(DSLContext dsl, ActivityRef ref, Board board, int limit) {
    return switch (board) {
      case FINDS -> {
        var count = DSL.count();
        yield dsl.select(SEASONAL_HUNT_FINDS.PLAYER_ID, count)
            .from(SEASONAL_HUNT_FINDS)
            .where(huntRows(ref))
            .groupBy(SEASONAL_HUNT_FINDS.PLAYER_ID)
            .orderBy(count.desc(), SEASONAL_HUNT_FINDS.PLAYER_ID.asc())
            .limit(limit)
            .fetch(row -> new Leader(UUID.fromString(row.value1()), row.value2()));
      }
      case TALLY ->
          dsl.select(SEASONAL_TALLIES.PLAYER_ID, SEASONAL_TALLIES.AMOUNT)
              .from(SEASONAL_TALLIES)
              .where(tallyRows(ref))
              .and(SEASONAL_TALLIES.AMOUNT.gt(0L))
              .orderBy(SEASONAL_TALLIES.AMOUNT.desc(), SEASONAL_TALLIES.PLAYER_ID.asc())
              .limit(limit)
              .fetch(row -> new Leader(UUID.fromString(row.value1()), row.value2()));
    };
  }

  static List<Played> played(DSLContext dsl) {
    return dsl.fetch(
            """
            SELECT event_id, year, COUNT(DISTINCT player_id) AS participants FROM (
              SELECT event_id, year, player_id FROM seasonal_door_visits
              UNION SELECT event_id, year, player_id FROM seasonal_hunt_finds
              UNION SELECT event_id, year, player_id FROM seasonal_tallies WHERE amount > 0
            ) GROUP BY event_id, year ORDER BY event_id, year
            """)
        .map(row ->
            new Played(
                row.get("event_id", String.class),
                row.get("year", Integer.class),
                row.get("participants", Integer.class)));
  }

  static boolean isCurrencyExpired(DSLContext dsl, String eventId, int year) {
    return dsl.fetchExists(
        DSL.selectOne()
            .from(DSL.table("seasonal_currency_expirations"))
            .where(DSL.field("event_id", String.class).eq(eventId))
            .and(DSL.field("year", Integer.class).eq(year)));
  }

  static void recordCurrencyExpired(DSLContext dsl, CurrencyExpiration expiration) {
    dsl.execute(
        "INSERT INTO seasonal_currency_expirations (event_id, year, expired_at, players_swept, total_expired) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        expiration.eventId(),
        expiration.year(),
        expiration.at().toEpochMilli(),
        expiration.playersSwept(),
        expiration.totalExpired());
  }

  static ActivitySummary activitySummary(
      DSLContext dsl, ActivityRef ref, Activity activity, int leaderLimit) {
    return switch (activity) {
      case Activity.Doors _ -> {
        var rows = doorRows(ref);
        long total = dsl.fetchCount(SEASONAL_DOOR_VISITS, rows);
        var rawParticipants =
            dsl.select(DSL.countDistinct(SEASONAL_DOOR_VISITS.PLAYER_ID))
                .from(SEASONAL_DOOR_VISITS)
                .where(rows)
                .fetchOne(0, Integer.class);
        int participants = rawParticipants == null ? 0 : rawParticipants;
        var count = DSL.count();
        var leaders =
            dsl.select(SEASONAL_DOOR_VISITS.PLAYER_ID, count)
                .from(SEASONAL_DOOR_VISITS)
                .where(rows)
                .groupBy(SEASONAL_DOOR_VISITS.PLAYER_ID)
                .orderBy(count.desc(), SEASONAL_DOOR_VISITS.PLAYER_ID.asc())
                .limit(leaderLimit)
                .fetch(row -> new Leader(UUID.fromString(row.value1()), row.value2()));
        yield new ActivitySummary(total, participants, leaders);
      }
      case Activity.Hunt _ -> {
        var rows = huntRows(ref);
        long total = dsl.fetchCount(SEASONAL_HUNT_FINDS, rows);
        var rawParticipants =
            dsl.select(DSL.countDistinct(SEASONAL_HUNT_FINDS.PLAYER_ID))
                .from(SEASONAL_HUNT_FINDS)
                .where(rows)
                .fetchOne(0, Integer.class);
        int participants = rawParticipants == null ? 0 : rawParticipants;
        var count = DSL.count();
        var leaders =
            dsl.select(SEASONAL_HUNT_FINDS.PLAYER_ID, count)
                .from(SEASONAL_HUNT_FINDS)
                .where(rows)
                .groupBy(SEASONAL_HUNT_FINDS.PLAYER_ID)
                .orderBy(count.desc(), SEASONAL_HUNT_FINDS.PLAYER_ID.asc())
                .limit(leaderLimit)
                .fetch(row -> new Leader(UUID.fromString(row.value1()), row.value2()));
        yield new ActivitySummary(total, participants, leaders);
      }
      case Activity.Goal _, Activity.Contest _ -> {
        var rows = tallyRows(ref);
        var rawTotal =
            dsl.select(DSL.sum(SEASONAL_TALLIES.AMOUNT))
                .from(SEASONAL_TALLIES)
                .where(rows)
                .fetchOne(0, Long.class);
        long total = rawTotal == null ? 0L : rawTotal;
        int participants =
            dsl.fetchCount(SEASONAL_TALLIES, rows.and(SEASONAL_TALLIES.AMOUNT.gt(0L)));
        var leaders =
            dsl.select(SEASONAL_TALLIES.PLAYER_ID, SEASONAL_TALLIES.AMOUNT)
                .from(SEASONAL_TALLIES)
                .where(rows)
                .and(SEASONAL_TALLIES.AMOUNT.gt(0L))
                .orderBy(SEASONAL_TALLIES.AMOUNT.desc(), SEASONAL_TALLIES.PLAYER_ID.asc())
                .limit(leaderLimit)
                .fetch(row -> new Leader(UUID.fromString(row.value1()), row.value2()));
        yield new ActivitySummary(total, participants, leaders);
      }
      case Activity.Drops _, Activity.XpBoost _, Activity.Content _ ->
          new ActivitySummary(0L, 0, List.of());
    };
  }

  static Condition doorRows(ActivityRef ref) {
    return SEASONAL_DOOR_VISITS
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_DOOR_VISITS.YEAR.eq(ref.year()))
        .and(SEASONAL_DOOR_VISITS.ACTIVITY_ID.eq(ref.activityId()));
  }

  static Condition huntRows(ActivityRef ref) {
    return SEASONAL_HUNT_FINDS
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_HUNT_FINDS.YEAR.eq(ref.year()))
        .and(SEASONAL_HUNT_FINDS.ACTIVITY_ID.eq(ref.activityId()));
  }

  static Condition tallyRows(ActivityRef ref) {
    return SEASONAL_TALLIES
        .EVENT_ID
        .eq(ref.eventId())
        .and(SEASONAL_TALLIES.YEAR.eq(ref.year()))
        .and(SEASONAL_TALLIES.ACTIVITY_ID.eq(ref.activityId()));
  }
}
