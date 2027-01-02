package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_DUEL_HISTORY;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_DUEL_ROSTER;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.shepherdjerred.thestorm.arena.app.store.DuelHistory;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelTally;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.json.JsonMapper;

/** Keep the event timeline out of gameplay reads. The match and all seats commit together. */
public final class JooqDuelHistory implements DuelHistory {
  // Persist and export the same flat shape. The grouping in the domain stays independent of JSON.
  private record MatchShape(
      @JsonUnwrapped DuelReport.Venue venue,
      @JsonUnwrapped DuelReport.Outcome outcome,
      @JsonUnwrapped DuelReport.Roster roster) {}

  private record OutcomeShape(@JsonUnwrapped DuelReport.Score score) {}

  private record RosterShape(@JsonUnwrapped DuelReport.Audience audience) {}

  private record EventShape(
      @JsonUnwrapped DuelReport.Moment moment,
      @JsonUnwrapped DuelTally.Action action,
      @JsonUnwrapped DuelReport.Point point) {}

  static final JsonMapper JSON =
      JsonMapper.builder()
          .addMixIn(DuelReport.class, MatchShape.class)
          .addMixIn(DuelReport.Outcome.class, OutcomeShape.class)
          .addMixIn(DuelReport.Roster.class, RosterShape.class)
          .addMixIn(DuelReport.Event.class, EventShape.class)
          .build();
  private final StormDatabase database;

  public JooqDuelHistory(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Boolean> record(UUID id, DuelReport report) {
    var h = ARENA_DUEL_HISTORY;
    var r = ARENA_DUEL_ROSTER;
    return database.write(dsl -> {
      var inserted =
          dsl.insertInto(h)
              .set(h.MATCH_ID, id.toString())
              .set(h.ENDED_AT, report.outcome().startedAt() + report.outcome().durationMs())
              .set(
                  h.PUBLIC_MATCH,
                  "public".equals(report.roster().rules().get("visibility")) ? 1 : 0)
              .set(h.SUMMARY, JSON.writeValueAsString(report.withEvents(List.of())))
              .set(h.TIMELINE, JSON.writeValueAsString(report.events()))
              .onConflict(h.MATCH_ID)
              .doNothing()
              .execute();
      if (inserted == 0) return false;
      for (var fighter : report.roster().players()) {
        dsl.insertInto(r)
            .set(r.MATCH_ID, id.toString())
            .set(r.PLAYER, fighter.uuid().toString())
            .set(r.NAME, fighter.name())
            .execute();
      }
      return true;
    });
  }

  @Override
  public CompletableFuture<List<Entry>> after(long cursor, int limit) {
    return database.read(dsl ->
        dsl.fetch(
                """
                SELECT sequence, match_id, ended_at, json_set(summary, '$.events', json(timeline)) AS payload
                FROM arena_duel_history WHERE public_match = 1 AND sequence > ?
                ORDER BY sequence LIMIT ?
                """,
                cursor,
                limit)
            .map(row ->
                new Entry(
                    row.get("sequence", Long.class),
                    UUID.fromString(row.get("match_id", String.class)),
                    Instant.ofEpochMilli(row.get("ended_at", Long.class)),
                    row.get("payload", String.class))));
  }

  @Override
  public CompletableFuture<List<DuelReport>> visible(UUID viewer, boolean includePrivate) {
    var h = ARENA_DUEL_HISTORY;
    var r = ARENA_DUEL_ROSTER;
    return database.read(dsl -> {
      var visible = h.PUBLIC_MATCH.eq(1);
      if (includePrivate)
        visible =
            visible.or(
                h.MATCH_ID.in(
                    dsl.select(r.MATCH_ID).from(r).where(r.PLAYER.eq(viewer.toString()))));
      return dsl.select(h.SUMMARY)
          .from(h)
          .where(visible)
          .orderBy(h.SEQUENCE.desc())
          .fetch(row -> JSON.readValue(row.value1(), DuelReport.class));
    });
  }
}
