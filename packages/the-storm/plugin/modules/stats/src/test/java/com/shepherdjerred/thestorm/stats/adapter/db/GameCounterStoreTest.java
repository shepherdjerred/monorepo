package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.counters.GameCounters.Cell;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class GameCounterStoreTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final GameCounter FLIGHTS = GameCounter.LAUNCH_TOWER_FLIGHTS;
  private static final Instant NOON = Instant.parse("2026-12-31T12:20:00Z");

  @TempDir Path directory;
  private StormDatabase database;
  private GameCounterStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("counters.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    store = new GameCounterStore(database);
    store.save(new GameCounters.Batch(Map.of(FLIGHTS, NOON), Map.of())).join();
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void savesInOneHourAddUpAndLeaveOnce() {
    save(NOON, Map.of(flight("h"), 2L));
    save(NOON.plusSeconds(10), Map.of(flight("h"), 3L, flight("i1"), 1L));

    assertThat(enqueue(NOON.plusSeconds(20))).isEqualTo(1);
    var event = queued().getFirst();
    assertThat(event.required("bucketStart").asString()).isEqualTo("2026-12-31T12:00:00Z");
    assertThat(event.required("counts").valueStream().map(JsonNode::toString))
        .containsExactly(
            "{\"key\":\"launch_tower_flights\",\"subkey\":\"h\",\"world\":\"skylands\",\"count\":5}",
            "{\"key\":\"launch_tower_flights\",\"subkey\":\"i1\",\"world\":\"skylands\",\"count\":1}");
    assertThat(event.required("tracked").get(0).required("since").asString())
        .isEqualTo(NOON.toString());

    // A second event waits for the first to be delivered, then carries only new counts.
    save(NOON.plusSeconds(30), Map.of(flight("h"), 1L));
    assertThat(enqueue(NOON.plusSeconds(40))).isZero();
    acknowledge();
    assertThat(enqueue(NOON.plusSeconds(50))).isEqualTo(1);
    assertThat(queued().getFirst().required("counts").get(0).required("count").asLong())
        .isEqualTo(1L);
  }

  @Test
  void aQuietCounterStillReportsThatItIsTracked() {
    assertThat(enqueue(NOON)).isEqualTo(1);
    var event = queued().getFirst();
    assertThat(event.required("counts").isEmpty()).isTrue();
    assertThat(event.required("tracked").size()).isEqualTo(1);
  }

  @Test
  void theSubkeyLimitHoldsAcrossRestarts() {
    var first = new HashMap<Cell, Long>();
    IntStream.range(0, FLIGHTS.maxSubkeys()).forEach(i -> first.put(flight("t" + i), 1L));
    assertThat(save(NOON, first)).isEmpty();

    store = new GameCounterStore(database);
    assertThat(save(NOON, Map.of(flight("late"), 4L, flight("t0"), 1L)))
        .isEqualTo(Map.of(FLIGHTS, 4L));
    enqueue(NOON);
    assertThat(queued().getFirst().required("counts").valueStream())
        .hasSize(FLIGHTS.maxSubkeys() + 1)
        .anyMatch(row ->
            row.required("subkey").asString().equals(GameCounters.OTHER)
                && row.required("count").asLong() == 4L)
        .noneMatch(row -> row.required("subkey").asString().equals("late"));
  }

  @Test
  void aBacklogLeavesByHourAndOnlyTheLastEventClaimsCompleteness() {
    save(NOON, Map.of(flight("h"), 1L));
    save(NOON.plusSeconds(3600), Map.of(flight("h"), 2L));
    save(NOON.plusSeconds(7200), Map.of(flight("h"), 3L));

    assertThat(enqueue(NOON.plusSeconds(7300))).isEqualTo(3);
    assertThat(queued())
        .extracting(event -> event.required("bucketStart").asString())
        .containsExactly("2026-12-31T12:00:00Z", "2026-12-31T13:00:00Z", "2026-12-31T14:00:00Z");
    assertThat(queued())
        .extracting(event -> event.required("tracked").size())
        .containsExactly(0, 0, 1);
  }

  @Test
  void queuedCountsSurviveAnOutboxTrim() {
    save(NOON, Map.of(flight("h"), 1L));
    enqueue(NOON);
    var outbox = new StatsOutbox(database, 1);
    database
        .write(dsl -> {
          outbox.insert(
              dsl, UUID.randomUUID(), NOON.toEpochMilli(), "{\"type\":\"connection_bounce\"}");
          outbox.trim(dsl);
          return true;
        })
        .join();
    assertThat(queued())
        .extracting(event -> event.required("type").asString())
        .containsExactly(GameCounterWire.TYPE);
  }

  private static Cell flight(String tower) {
    return new Cell(FLIGHTS, tower, "skylands", NOON);
  }

  private Map<GameCounter, Long> save(Instant at, Map<Cell, Long> counts) {
    var hourly = new HashMap<Cell, Long>();
    counts.forEach((cell, count) ->
        hourly.put(
            new Cell(cell.counter(), cell.subkey(), cell.world(), at.truncatedTo(ChronoUnit.HOURS)),
            count));
    return store.save(new GameCounters.Batch(Map.of(), hourly)).join();
  }

  private int enqueue(Instant at) {
    return store.enqueue(Stream.generate(UUID::randomUUID).limit(20).toList(), at).join();
  }

  private List<JsonNode> queued() {
    return new StatsOutbox(database, 100)
        .pending(100, true).join().stream().map(event -> JSON.readTree(event.eventJson())).toList();
  }

  private void acknowledge() {
    var outbox = new StatsOutbox(database, 100);
    outbox
        .acknowledge(
            outbox.pending(100, true).join().stream().map(event -> event.eventId()).toList())
        .join();
  }
}
