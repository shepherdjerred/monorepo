package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.ArenaRunMapper;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.SurvivalWire;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Stream;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;

/** How a finished run gets from the queue to storm-stats. */
final class ArenaRunExportTest {
  private static final Instant NOON = Instant.parse("2026-12-31T12:00:00Z");
  private static final UUID RUN = new UUID(0x4000L, 7);

  @TempDir Path directory;
  private final StatsTransport transport = mock(StatsTransport.class);
  private final List<String> sent = new ArrayList<>();
  private StormDatabase database;
  private JooqStatsStore store;
  private StatsService service;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("runs.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    store = new JooqStatsStore(database, 2);
    service =
        new StatsService(
            new StatsService.Dependencies(
                new StatsConfig("The Storm", "https://ts-mc.net", "URL", "TOKEN", 15, 60),
                store,
                transport,
                () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(
                () -> NOON, UUID::randomUUID, ComponentLogger.logger(ArenaRunExportTest.class)));
    when(transport.send(any()))
        .thenAnswer(call -> {
          for (var event : call.<StatsWire.IngestBatch>getArgument(0).events()) {
            sent.add(((JsonNode) event).required("type").asString());
          }
          return CompletableFuture.completedFuture(null);
        });
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void survivalRunsWaitForAStatsReleaseThatKnowsThemWhileTheRestIsSent() {
    knowsRuns(false);
    finish(ArenaRun.Mode.SURVIVAL, RUN);
    finish(ArenaRun.Mode.CLASSIC, new UUID(0x4000L, 8));
    service.flush().join();
    assertThat(sent).containsExactly("arena_run_completed");
    assertThat(queued())
        .extracting(StatsStore.PendingEvent::eventId)
        .containsExactly(ArenaRunMapper.eventId(RUN));

    knowsRuns(true);
    service.flush().join();
    assertThat(sent).hasSize(2);
    assertThat(queued()).isEmpty();
  }

  @Test
  void aFullQueueKeepsRunsAndARunReportedTwiceIsQueuedOnce() {
    finish(ArenaRun.Mode.SURVIVAL, RUN);
    finish(ArenaRun.Mode.SURVIVAL, RUN);
    for (var bounce = 0; bounce < 5; bounce++) {
      service.recordBounce(
          new StatsService.BounceInput(
              null, "Alice", BounceCategory.FULL, "full", null, null, null));
    }

    assertThat(queued())
        .hasSize(2)
        .first()
        .extracting(StatsStore.PendingEvent::eventId)
        .isEqualTo(ArenaRunMapper.eventId(RUN));
  }

  @Test
  void theGameAndTheContractNameTheSameUsesForEmeralds() {
    assertThat(Stream.of(EmeraldUse.values()).map(use -> use.name().toLowerCase(Locale.ROOT)))
        .containsExactlyElementsOf(SurvivalWire.EMERALD_USES);
  }

  private void knowsRuns(boolean known) {
    when(transport.supportsArenaRunDetails()).thenReturn(CompletableFuture.completedFuture(known));
  }

  private List<StatsStore.PendingEvent> queued() {
    return store.pendingEvents(10).join();
  }

  private void finish(ArenaRun.Mode mode, UUID id) {
    var alice =
        new ArenaRun.Fighter(
            new ArenaRun.Who(new UUID(0x4000L, 1), "Alice", Optional.of("medic")),
            new ArenaRun.Combat(3, 9, Map.of()),
            new ArenaRun.Earned(0, 0, 4, 9),
            ArenaRun.Progress.NONE);
    var run =
        new ArenaRun(
            id,
            new ArenaRun.Arena("arena", mode),
            new ArenaRun.Course(NOON.minusSeconds(60), NOON, ArenaRun.Ending.FALLEN, List.of()),
            List.of(alice));
    service.recordEvent(ArenaRunMapper.eventId(id), NOON, ArenaRunMapper.toWireEvent(run));
  }
}
