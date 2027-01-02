package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.arena.app.DuelResults;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.InsightsWire;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.json.JsonMapper;

/** A bounded public journal page and its checkpoint commit together. No private sessions. */
public final class DuelExporter {
  private static final String STREAM = "duel_match_completed";
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private final StormDatabase database;
  private final DuelResults results;

  public DuelExporter(StormDatabase database, DuelResults results) {
    this.database = database;
    this.results = results;
  }

  public CompletableFuture<Void> copyPage() {
    return database
        .read(dsl -> StaffEvidenceExporter.cursor(dsl, STREAM))
        .thenCompose(cursor -> results.after(cursor, 8))
        .thenCompose(this::save);
  }

  private CompletableFuture<Void> save(List<DuelResults.Entry> rows) {
    if (rows.isEmpty()) return CompletableFuture.completedFuture(null);
    return database
        .write(dsl -> {
          long cursor = StaffEvidenceExporter.cursor(dsl, STREAM);
          for (var row : rows) {
            if (row.sequence() <= cursor) continue;
            String id = row.matchId().toString();
            var event =
                new InsightsWire.DuelMatchCompletedEvent(
                    STREAM, id, row.endedAt().toString(), JSON.readTree(row.json()));
            StaffEvidenceExporter.enqueue(dsl, id, row.endedAt(), event);
            cursor = row.sequence();
          }
          StaffEvidenceExporter.checkpoint(dsl, STREAM, cursor);
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
