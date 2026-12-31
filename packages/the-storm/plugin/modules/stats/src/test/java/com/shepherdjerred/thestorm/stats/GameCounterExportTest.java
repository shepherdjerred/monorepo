package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.adapter.http.HttpStatsTransport;
import com.shepherdjerred.thestorm.stats.adapter.http.StatsEndpoint;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.random.RandomGenerator;
import org.bukkit.World;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Runs the exporter against a storm-stats that does, and does not, know gameplay totals. */
final class GameCounterExportTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final GameCounter FLIGHTS = GameCounter.LAUNCH_TOWER_FLIGHTS;
  private static final String OLD_STATS =
      "{\"staffEvidence\":true,\"staffStanding\":true,\"insights\":true}";
  private static final String NEW_STATS = "{\"insights\":true,\"gameCounters\":true}";

  @TempDir Path directory;
  private final List<JsonNode> received = new CopyOnWriteArrayList<>();
  private final GameMetrics metrics = new GameMetrics();
  private final GameCounters counters = new GameCounters(GameCounterExportTest::now);
  private volatile String capabilities = OLD_STATS;
  private World skylands;
  private HttpServer http;
  private StormDatabase database;
  private JooqStatsStore outbox;
  private StatsService service;
  private GameCounterExport export;

  private static Instant now() {
    return Instant.parse("2026-12-31T12:20:00Z");
  }

  @BeforeEach
  void start() throws IOException {
    http = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    http.createContext("/api/v1/ingest/capabilities", exchange -> reply(exchange, capabilities));
    http.createContext(
        "/api/v1/ingest",
        exchange -> {
          received.add(JSON.readTree(exchange.getRequestBody().readAllBytes()));
          reply(exchange, "{}");
        });
    http.start();

    var server = MockBukkit.mock();
    skylands = server.addSimpleWorld("skylands");
    var plugin = MockBukkit.createMockPlugin();
    database = StormDatabase.open(directory.resolve("export.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    outbox = new JooqStatsStore(database);
    var config = new StatsConfig("The Storm", "https://ts-mc.net", "URL", "TOKEN", 15, 60);
    var environment =
        Map.of("URL", "http://127.0.0.1:" + http.getAddress().getPort(), "TOKEN", "test-token-123");
    var endpoint =
        StatsEndpoint.resolve(config, key -> Optional.ofNullable(environment.get(key)))
            .orElseThrow();
    service =
        new StatsService(
            new StatsService.Dependencies(
                config,
                outbox,
                new HttpStatsTransport(endpoint),
                () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(
                GameCounterExportTest::now, UUID::randomUUID, plugin.getComponentLogger()));
    var services = new Services();
    services.provide(GameCounters.class, counters);
    services.provide(GameMetrics.class, metrics);
    export =
        new GameCounterExport(
            new ModuleContext(
                plugin,
                plugin.getLifecycleManager(),
                new PaperScheduler(plugin),
                new DirectComputePool(),
                database,
                services,
                directory,
                GameCounterExportTest::now,
                RandomGenerator.getDefault(),
                plugin.getComponentLogger(),
                ProductAnalytics.disabled()),
            service,
            UUID::randomUUID);
    counters.declare(FLIGHTS, List.of("h"));
  }

  @AfterEach
  void stop() {
    export.close();
    service.close();
    database.close();
    http.stop(0);
    MockBukkit.unmock();
  }

  @Test
  void countsWaitForAStatsReleaseThatAcceptsThem() {
    counters.add(FLIGHTS, "h", skylands);
    assertThat(export.export().join()).isZero();
    assertThat(outbox.pendingEvents(10).join()).isEmpty();
    counters.add(FLIGHTS, "h", skylands);
    assertThat(export.export().join()).isZero();

    capabilities = NEW_STATS;
    assertThat(export.export().join()).isEqualTo(1);
    service.flush().join();

    assertThat(received).hasSize(1);
    var event = received.getFirst().required("events").get(0);
    assertThat(event.required("counts").toString())
        .isEqualTo(
            "[{\"key\":\"launch_tower_flights\",\"subkey\":\"h\",\"world\":\"skylands\",\"count\":2}]");
    assertThat(outbox.pendingEvents(10).join()).isEmpty();
  }

  @Test
  void shutdownSavesWhatWasCounted() {
    counters.add(FLIGHTS, "h", skylands);
    export.close();
    assertThat(
            database
                .read(dsl ->
                    dsl.fetch("SELECT amount FROM stats_counter_pending")
                        .getValues("amount", Long.class))
                .join())
        .containsExactly(1L);
  }

  @Test
  void aFailedSaveIsRetriedWithoutLosingCounts() {
    database.write(dsl -> dsl.execute("ALTER TABLE stats_counter_pending RENAME TO away")).join();
    counters.add(FLIGHTS, "h", skylands);
    assertThat(export.save().join()).isFalse();
    database.write(dsl -> dsl.execute("ALTER TABLE away RENAME TO stats_counter_pending")).join();
    counters.add(FLIGHTS, "h", skylands);
    capabilities = NEW_STATS;
    assertThat(export.export().join()).isEqualTo(1);
    assertThat(outbox.pendingEvents(1).join().getFirst().eventJson()).contains("\"count\":2");
  }

  @Test
  void foldedCountsShowInTheMetric() {
    counters.add(FLIGHTS, "nowhere", skylands);
    counters.add(FLIGHTS, "nowhere", skylands);
    export.save().join();
    assertThat(metrics.counters())
        .filteredOn(counter -> counter.name().equals(GameCounterExport.FOLDED_METRIC))
        .singleElement()
        .satisfies(
            counter -> assertThat(counter.values()).isEqualTo(Map.of(List.of(FLIGHTS.key()), 2L)));
  }

  private static void reply(HttpExchange exchange, String body) throws IOException {
    var bytes = body.getBytes(StandardCharsets.UTF_8);
    exchange.sendResponseHeaders(200, bytes.length);
    exchange.getResponseBody().write(bytes);
    exchange.close();
  }
}
