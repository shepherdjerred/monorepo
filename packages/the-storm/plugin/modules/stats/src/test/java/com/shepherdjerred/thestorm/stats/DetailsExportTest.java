package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class DetailsExportTest {
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final Instant NOON = Instant.parse("2026-12-31T12:00:00Z");

  @TempDir Path directory;
  private final StatsTransport transport = mock(StatsTransport.class);
  private final ModuleContext context = mock(ModuleContext.class);
  private final AtomicInteger reads = new AtomicInteger();
  private Instant now = NOON;
  private StormDatabase database;
  private JooqStatsStore store;
  private StatsService service;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("export.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    store = new JooqStatsStore(database);
    var logger = ComponentLogger.logger(DetailsExportTest.class);
    service =
        new StatsService(
            new StatsService.Dependencies(
                new StatsConfig("The Storm", "https://ts-mc.net", "URL", "TOKEN", 15, 60),
                store,
                transport,
                () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(() -> now, UUID::randomUUID, logger));
    var scheduler = mock(Scheduler.class);
    when(scheduler.repeatOnMainThread(any(), any(), any())).thenReturn(mock(Cancellable.class));
    when(context.scheduler()).thenReturn(scheduler);
    when(context.database()).thenReturn(database);
    when(context.time()).thenReturn(() -> now);
    when(context.logger()).thenReturn(logger);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void resetsAndDetailsWaitForAStatsReleaseThatAcceptsThem() {
    store.resetPlayer(ALICE, NOON.minusSeconds(60)).join();
    try (var export = new DetailsExport(context, service, List.of(mining(this::mined)))) {
      accepts(false);
      assertThat(export.export().join()).isZero();
      assertThat(reads).hasValue(0);
      assertThat(store.pendingEvents(10).join()).isEmpty();

      accepts(true);
      assertThat(export.export().join()).isEqualTo(2);
      assertThat(store.pendingEvents(10).join())
          .extracting(event -> event.eventJson().contains(DetailsWire.PLAYER_RESET))
          .containsExactly(true, false);
    }
  }

  @Test
  void aStreamIsReadOncePerPeriodAndOneFailureDoesNotStopTheRest() {
    accepts(true);
    DetailStream<DetailsWire.Mining> broken =
        mining(() -> {
          throw new IllegalStateException("unreadable");
        });
    try (var export = new DetailsExport(context, service, List.of(broken, mining(this::mined)))) {
      assertThat(export.export().join()).isEqualTo(1);
      now = NOON.plus(DetailsExport.PERIOD);
      assertThat(export.export().join()).isZero();
      assertThat(reads).hasValue(1);
      now = NOON.plus(Duration.ofHours(6));
      export.export().join();
      assertThat(reads).hasValue(2);
    }
  }

  private void accepts(boolean details) {
    when(transport.supportsDetails()).thenReturn(CompletableFuture.completedFuture(details));
  }

  private CompletableFuture<List<Row<DetailsWire.Mining>>> mined() {
    reads.incrementAndGet();
    var row = new DetailsWire.Mining(ALICE.toString(), NOON.toString(), Map.of());
    return CompletableFuture.completedFuture(List.of(new Row<>(ALICE.toString(), row)));
  }

  private static DetailStream<DetailsWire.Mining> mining(
      Supplier<CompletableFuture<List<Row<DetailsWire.Mining>>>> read) {
    return new DetailStream<>(
        DetailsWire.PLAYER_MINING,
        Duration.ofHours(6),
        read,
        new DetailStream.Pages<>(100, DetailsWire.PlayerMining::new));
  }
}
