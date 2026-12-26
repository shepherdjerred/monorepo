package com.shepherdjerred.thestorm.stats.adapter.db;

import static com.shepherdjerred.thestorm.stats.adapter.db.generated.Tables.STATS_OUTBOX;
import static com.shepherdjerred.thestorm.stats.adapter.db.generated.Tables.STATS_OUTBOX_QUARANTINE;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.StatsStore.PendingEvent;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.impl.DSL;
import org.slf4j.Logger;

/** Queued events: read, acknowledged, or set aside when storm-stats refuses them. */
final class StatsOutbox {
  private final StormDatabase database;

  StatsOutbox(StormDatabase database) {
    this.database = database;
  }

  CompletableFuture<List<PendingEvent>> pending(int limit) {
    return database.read(dsl ->
        dsl.select(STATS_OUTBOX.EVENT_ID, STATS_OUTBOX.EVENT_JSON)
            .from(STATS_OUTBOX)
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
