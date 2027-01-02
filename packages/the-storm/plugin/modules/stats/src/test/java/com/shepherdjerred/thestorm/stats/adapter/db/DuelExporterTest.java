package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.DuelResults;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

final class DuelExporterTest {
  @Test
  void queuesOnlyUnsentPublicMatchesAndWaitsForSupport(@TempDir Path dir) {
    try (var db = StormDatabase.open(dir.resolve("duels.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      var entry =
          new DuelResults.Entry(1L, UUID.randomUUID(), Instant.EPOCH, "{\"court\":\"the-pit\"}");
      var exporter =
          new DuelExporter(
              db,
              (cursor, limit) ->
                  CompletableFuture.completedFuture(cursor == 0 ? List.of(entry) : List.of()));
      exporter.copyPage().join();
      var store = new JooqStatsStore(db);
      assertThat(store.pendingEvents(10, new StatsStore.Formats(true, false)).join()).isEmpty();
      var events = store.pendingEvents(10).join();
      assertThat(events).hasSize(1);
      var node = JsonMapper.builder().build().readTree(events.getFirst().eventJson());
      assertThat(node.required("match").required("court").asString()).isEqualTo("the-pit");
      assertThat(node.required("type").asString()).isEqualTo("duel_match_completed");
      store.acknowledgeEvents(List.of(entry.matchId())).join();
      exporter.copyPage().join();
      assertThat(store.pendingEvents(10).join()).isEmpty();
    }
  }
}
