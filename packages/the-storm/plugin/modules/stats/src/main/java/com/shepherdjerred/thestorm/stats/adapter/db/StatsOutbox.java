package com.shepherdjerred.thestorm.stats.adapter.db;

import static com.shepherdjerred.thestorm.stats.adapter.db.generated.Tables.STATS_OUTBOX;
import static com.shepherdjerred.thestorm.stats.adapter.db.generated.Tables.STATS_OUTBOX_QUARANTINE;
import static com.shepherdjerred.thestorm.stats.adapter.db.generated.Tables.STATS_PLAYER;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.StatsStore.PendingEvent;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.StatsWrite;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.slf4j.Logger;
import tools.jackson.databind.json.JsonMapper;

/** Queued events: read, acknowledged, or set aside when storm-stats refuses them. */
final class StatsOutbox {
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final StormDatabase database;
  private final int maxEvents;

  StatsOutbox(StormDatabase database, int maxEvents) {
    this.database = database;
    this.maxEvents = maxEvents;
  }

  void enqueueDraft(DSLContext dsl, StatsWrite.OutboxDraft draft) {
    StatsWire.IngestEvent event =
        switch (draft) {
          case StatsWrite.OutboxDraft.Ready ready -> ready.wireEvent();
          case StatsWrite.OutboxDraft.SessionStartNeedsFirstSeen pending -> {
            var storedFirstSeen =
                dsl.select(STATS_PLAYER.FIRST_SEEN_MS)
                    .from(STATS_PLAYER)
                    .where(STATS_PLAYER.PLAYER_UUID.eq(pending.playerUuid().toString()))
                    .fetchOne(STATS_PLAYER.FIRST_SEEN_MS);
            long firstSeenMs =
                storedFirstSeen == null ? pending.occurredAt().toEpochMilli() : storedFirstSeen;
            yield new StatsWire.SessionStartedEvent(
                "session_started",
                pending.eventId().toString(),
                pending.occurredAt().toString(),
                pending.sessionId().toString(),
                pending.playerUuid().toString(),
                pending.playerName(),
                Instant.ofEpochMilli(firstSeenMs).toString(),
                pending.platform(),
                pending.clientVersion(),
                pending.clientBrand(),
                pending.joinAddress(),
                pending.countryCode(),
                pending.countryName());
          }
        };
    insert(dsl, draft.eventId(), draft.occurredAt().toEpochMilli(), JSON.writeValueAsString(event));
  }

  void insert(DSLContext dsl, UUID eventId, long occurredMs, String eventJson) {
    dsl.insertInto(STATS_OUTBOX)
        .columns(STATS_OUTBOX.EVENT_ID, STATS_OUTBOX.OCCURRED_MS, STATS_OUTBOX.EVENT_JSON)
        .values(eventId.toString(), occurredMs, eventJson)
        .onConflict(STATS_OUTBOX.EVENT_ID)
        .doNothing()
        .execute();
  }

  void trim(DSLContext dsl) {
    int count = dsl.fetchCount(STATS_OUTBOX);
    if (count > maxEvents) {
      int excess = count - maxEvents;
      dsl.deleteFrom(STATS_OUTBOX)
          .where(
              STATS_OUTBOX.SEQ.in(
                  dsl.select(STATS_OUTBOX.SEQ)
                      .from(STATS_OUTBOX)
                      // Journal checkpoints cannot be rewound after an outbox trim, and nothing
                      // else remembers a finished arena run.
                      // Retain those events until the receiving service acknowledges them.
                      .where(
                          DSL.condition(
                              "json_extract({0}, '$.type') NOT IN ('arena_run_completed', 'duel_match_completed', 'insights_snapshot', 'game_counters', 'staff_evidence', 'staff_moderation', 'staff_safety_reset', 'staff_mining', 'staff_evidence_chunk', 'staff_moderation_chunk', 'staff_moderation_reset', 'staff_mining_reset', 'staff_standing', 'staff_standing_reset') AND json_extract({0}, '$.type') NOT IN ('"
                                  + String.join("', '", DetailsWire.TYPES)
                                  + "')",
                              STATS_OUTBOX.EVENT_JSON))
                      .orderBy(STATS_OUTBOX.SEQ.asc())
                      .limit(excess)))
          .execute();
    }
  }

  CompletableFuture<List<PendingEvent>> pending(int limit, boolean arenaDetails) {
    return pending(limit, arenaDetails, true);
  }

  CompletableFuture<List<PendingEvent>> pending(int limit, boolean arenaDetails, boolean duels) {
    return database.read(dsl ->
        dsl.select(STATS_OUTBOX.EVENT_ID, STATS_OUTBOX.EVENT_JSON)
            .from(STATS_OUTBOX)
            .where(
                arenaDetails
                    ? DSL.noCondition()
                    : DSL.condition(
                        "json_extract({0}, '$.survival') IS NULL", STATS_OUTBOX.EVENT_JSON))
            .and(
                duels
                    ? DSL.noCondition()
                    : DSL.condition(
                        "json_extract({0}, '$.type') <> 'duel_match_completed'",
                        STATS_OUTBOX.EVENT_JSON))
            .orderBy(STATS_OUTBOX.SEQ.asc())
            .limit(limit)
            .fetch(row ->
                new PendingEvent(
                    UUID.fromString(row.get(STATS_OUTBOX.EVENT_ID)),
                    row.get(STATS_OUTBOX.EVENT_JSON))));
  }

  CompletableFuture<Void> acknowledge(List<UUID> eventIds) {
    if (eventIds.isEmpty()) {
      return CompletableFuture.completedFuture(null);
    }
    var ids = eventIds.stream().map(UUID::toString).toList();
    return database
        .write(dsl -> dsl.deleteFrom(STATS_OUTBOX).where(STATS_OUTBOX.EVENT_ID.in(ids)).execute())
        .thenAccept(deleted -> {});
  }

  CompletableFuture<Integer> quarantine(Map<UUID, String> reasons, Instant at) {
    return database.write(dsl -> {
      int moved = 0;
      for (var refused : reasons.entrySet()) {
        var id = refused.getKey().toString();
        dsl.insertInto(STATS_OUTBOX_QUARANTINE)
            .select(
                dsl.select(
                        STATS_OUTBOX.SEQ,
                        STATS_OUTBOX.EVENT_ID,
                        STATS_OUTBOX.OCCURRED_MS,
                        STATS_OUTBOX.EVENT_JSON,
                        DSL.val(refused.getValue()),
                        DSL.val(at.toEpochMilli()))
                    .from(STATS_OUTBOX)
                    .where(STATS_OUTBOX.EVENT_ID.eq(id)))
            .execute();
        moved += dsl.deleteFrom(STATS_OUTBOX).where(STATS_OUTBOX.EVENT_ID.eq(id)).execute();
      }
      return moved;
    });
  }

  /**
   * Requeues every quarantined event in its old place. A release may have fixed the contract, so
   * each server start gives refused events another try.
   */
  void release(Logger logger) {
    var released =
        database.write(dsl -> {
          dsl.insertInto(
                  STATS_OUTBOX,
                  STATS_OUTBOX.SEQ,
                  STATS_OUTBOX.EVENT_ID,
                  STATS_OUTBOX.OCCURRED_MS,
                  STATS_OUTBOX.EVENT_JSON)
              .select(
                  dsl.select(
                          STATS_OUTBOX_QUARANTINE.SEQ,
                          STATS_OUTBOX_QUARANTINE.EVENT_ID,
                          STATS_OUTBOX_QUARANTINE.OCCURRED_MS,
                          STATS_OUTBOX_QUARANTINE.EVENT_JSON)
                      .from(STATS_OUTBOX_QUARANTINE))
              .execute();
          return dsl.deleteFrom(STATS_OUTBOX_QUARANTINE).execute();
        });
    var _ =
        released.whenComplete((count, failure) -> {
          if (failure != null) {
            logger.error("Could not requeue quarantined stats events", failure);
          }
        });
  }
}
