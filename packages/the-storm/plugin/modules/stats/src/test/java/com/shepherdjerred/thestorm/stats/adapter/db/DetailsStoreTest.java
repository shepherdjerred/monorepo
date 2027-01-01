package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class DetailsStoreTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Instant NOON = Instant.parse("2026-12-31T12:00:00Z");
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);

  private static final DetailStream<DetailsWire.Mining> MINING =
      new DetailStream<>(
          DetailsWire.PLAYER_MINING,
          Duration.ofHours(6),
          () -> CompletableFuture.completedFuture(List.of()),
          new DetailStream.Pages<>(1, DetailsWire.PlayerMining::new));

  private static final DetailStream<DetailsWire.TownDetails> TOWNS =
      new DetailStream<DetailsWire.TownDetails>(
          DetailsWire.TOWN_DETAILS,
          Duration.ofMinutes(15),
          () -> CompletableFuture.completedFuture(List.of()),
          new DetailStream.Pages<>(1, List::getFirst));

  @TempDir Path directory;
  private StormDatabase database;
  private JooqStatsStore stats;
  private DetailsStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("details.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    stats = new JooqStatsStore(database);
    store = new DetailsStore(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void onlyChangedRowsLeaveInPages() {
    assertThat(enqueue(NOON, List.of(mined(ALICE, 5), mined(BOB, 5)))).isEqualTo(2);
    // Queued already: wait for delivery before queueing more of the same type.
    assertThat(enqueue(NOON.plusSeconds(1), List.of(mined(ALICE, 6), mined(BOB, 5)))).isZero();
    deliver();
    assertThat(enqueue(NOON.plusSeconds(2), List.of(mined(ALICE, 6), mined(BOB, 5)))).isEqualTo(1);
    var row = deliver().getFirst().required("players").get(0);
    assertThat(row.required("playerUuid").asString()).isEqualTo(ALICE.toString());
    assertThat(row.required("mined").required("stone").asInt()).isEqualTo(6);
    assertThat(enqueue(NOON.plusSeconds(3), List.of(mined(ALICE, 6), mined(BOB, 5)))).isZero();
  }

  @Test
  void aResetIsQueuedOnceAndTheSameStateIsSentAgainAfterIt() {
    enqueue(NOON, List.of(mined(ALICE, 5), mined(BOB, 5)));
    deliver();
    stats.resetPlayer(ALICE, NOON.plusSeconds(10)).join();
    assertThat(store.enqueueResets().join()).isEqualTo(1);
    assertThat(store.enqueueResets().join()).isZero();
    var reset = deliver().getFirst();
    assertThat(reset.required("type").asString()).isEqualTo(DetailsWire.PLAYER_RESET);
    assertThat(reset.required("occurredAt").asString()).isEqualTo(NOON.plusSeconds(10).toString());

    // Read before the reset: storm-stats would drop it, so it isn't sent or remembered.
    assertThat(enqueue(NOON.plusSeconds(9), List.of(mined(ALICE, 5)))).isZero();
    assertThat(enqueue(NOON.plusSeconds(20), List.of(mined(ALICE, 5), mined(BOB, 5)))).isEqualTo(2);
  }

  @Test
  void anUnchangedCompleteSetIsSentAgainAfterAReset() {
    var member = new DetailsWire.TownMember(ALICE.toString(), "Alice", "owner");
    var town =
        new DetailsWire.Town(
            new DetailsWire.TownHeader(BOB.toString(), "Exampleton", "town", null),
            List.of(member),
            List.of());
    var rows =
        List.of(new Row<>("towns", new DetailsWire.TownDetails(List.of(town), List.of(), null)));
    assertThat(store.enqueue(TOWNS, rows, NOON).join()).isEqualTo(1);
    deliver();
    assertThat(store.enqueue(TOWNS, rows, NOON.plusSeconds(5)).join()).isZero();

    stats.resetPlayer(ALICE, NOON.plusSeconds(10)).join();
    store.enqueueResets().join();
    assertThat(store.enqueue(TOWNS, rows, NOON.plusSeconds(20)).join()).isEqualTo(1);
  }

  @Test
  void queuedDetailsSurviveAnOutboxTrim() {
    enqueue(NOON, List.of(mined(ALICE, 5)));
    var outbox = new StatsOutbox(database, 1);
    database
        .write(dsl -> {
          outbox.insert(
              dsl, UUID.randomUUID(), NOON.toEpochMilli(), "{\"type\":\"connection_bounce\"}");
          outbox.trim(dsl);
          return true;
        })
        .join();
    assertThat(deliver())
        .extracting(event -> event.required("type").asString())
        .containsExactly(DetailsWire.PLAYER_MINING);
  }

  @Test
  void anEventTooLargeToDeliverIsNotQueued() {
    var town =
        new DetailsWire.Town(
            new DetailsWire.TownHeader(
                ALICE.toString(), "x".repeat(DetailsStore.MAX_EVENT_BYTES), "town", null),
            List.of(),
            List.of());
    var row = new Row<>("towns", new DetailsWire.TownDetails(List.of(town), List.of(), null));
    assertThat(store.enqueue(TOWNS, List.of(row), NOON))
        .failsWithin(Duration.ofSeconds(5))
        .withThrowableThat()
        .withMessageContaining("the limit is");
    assertThat(deliver()).isEmpty();
  }

  private static Row<DetailsWire.Mining> mined(UUID player, long stone) {
    return new Row<>(
        player.toString(),
        new DetailsWire.Mining(player.toString(), NOON.toString(), Map.of("stone", stone)));
  }

  private int enqueue(Instant at, List<Row<DetailsWire.Mining>> rows) {
    return store.enqueue(MINING, rows, at).join();
  }

  /** Takes everything queued, as a delivery would. */
  private List<JsonNode> deliver() {
    var queued = stats.pendingEvents(100).join();
    stats.acknowledgeEvents(queued.stream().map(event -> event.eventId()).toList()).join();
    return queued.stream().map(event -> JSON.readTree(event.eventJson())).toList();
  }
}
