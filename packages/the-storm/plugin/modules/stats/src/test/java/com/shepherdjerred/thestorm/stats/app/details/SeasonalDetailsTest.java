package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.NameFallbacks;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

final class SeasonalDetailsTest {
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);
  private static final SeasonalStatsRead.EventMeta VIGIL =
      new SeasonalStatsRead.EventMeta("winter_vigil", "Winter Vigil", "winter", "vigil_embers");
  private static final SeasonalStatsRead.Dates DATES =
      new SeasonalStatsRead.Dates("2026-12-24", "2027-01-01");
  private static final SeasonalStatsRead.ActivityMeta DERBY =
      new SeasonalStatsRead.ActivityMeta("derby", "Ice Derby", "contest");

  @Test
  void aStandingWithoutANameIsLeftOutButStillCounted() {
    var rows = read(1, true);

    assertThat(rows).extracting(row -> row.key()).containsExactly("winter_vigil/2026");
    var result = (DetailsWire.SeasonalResult) rows.getFirst().value();
    assertThat(result.edition()).isEqualTo(new DetailsWire.SeasonalEdition(2026, true, 2));
    assertThat(result.activities())
        .containsExactly(
            new DetailsWire.SeasonalActivityResult(
                new SeasonalWire.ActivitySnapshot(
                    new SeasonalWire.ActivityHeader("derby", "Ice Derby", "contest"),
                    new SeasonalWire.ActivityTotals(12L, 0L, 2),
                    List.of(new SeasonalWire.Standing(BOB.toString(), "Bob", 5L))),
                new DetailsWire.SeasonalRewards(List.of(), 5)));
  }

  /** Stats keeps the first complete result, so it must not be one that lost a name. */
  @Test
  void aCompleteResultWaitsUntilEveryNameSourceWorks() {
    var broken = new AtomicBoolean(true);
    RecordedNames flaky =
        () ->
            broken.get()
                ? CompletableFuture.failedFuture(new IllegalStateException("not ready"))
                : named(ALICE, "Alice");
    var sources = List.of(flaky, () -> named(BOB, "Bob"));

    assertThat(results(new Example(true), sources)).isEmpty();
    assertThat(results(new Example(false), sources))
        .singleElement()
        .satisfies(result -> assertThat(names(result)).containsExactly("Bob"));

    broken.set(false);
    assertThat(results(new Example(true), sources))
        .singleElement()
        .satisfies(result -> assertThat(names(result)).containsExactly("Alice", "Bob"));
  }

  /** An older storm-stats would refuse a result, but has always taken the calendar. */
  @Test
  void onlyTheCalendarIsSentUntilStatsTakesResults() {
    assertThat(read(0, false)).hasSize(1);
    assertThat(read(1, false)).isEmpty();
  }

  private static CompletableFuture<List<RecordedNames.RecordedName>> named(
      UUID player, String name) {
    return CompletableFuture.completedFuture(
        List.of(new RecordedNames.RecordedName(player, name, null)));
  }

  private static List<String> names(DetailsWire.SeasonalResult result) {
    return result.activities().getFirst().activity().leaders().stream()
        .map(standing -> standing.name())
        .toList();
  }

  private static List<DetailsWire.SeasonalResult> results(
      Example example, List<RecordedNames> sources) {
    return streams(example, sources, true).get(1).read().get().join().stream()
        .map(row -> (DetailsWire.SeasonalResult) row.value())
        .toList();
  }

  private static List<? extends DetailStream.Row<?>> read(int stream, boolean supported) {
    return streams(new Example(true), List.of(() -> named(BOB, "Bob")), supported)
        .get(stream)
        .read()
        .get()
        .join();
  }

  private static List<DetailStream<?>> streams(
      Example example, List<RecordedNames> sources, boolean supported) {
    var names = new NameFallbacks(sources, LoggerFactory.getLogger(SeasonalDetailsTest.class));
    return new SeasonalDetails(
            example,
            () -> names.fillNoting(Map.of()),
            () -> CompletableFuture.completedFuture(supported))
        .streams();
  }

  private record Example(boolean complete) implements SeasonalStatsRead {
    @Override
    public CompletableFuture<Snapshot> snapshot() {
      throw new UnsupportedOperationException();
    }

    @Override
    public List<YearlyEvent> calendar() {
      return List.of(new YearlyEvent(VIGIL, DATES, List.of(DERBY)));
    }

    @Override
    public CompletableFuture<List<Result>> results() {
      var derby =
          new ActivitySnapshot(
              DERBY,
              new ActivityMetrics(12, 0, 2),
              List.of(
                  new Standing(ALICE, ALICE.toString(), 7), new Standing(BOB, BOB.toString(), 5)));
      return CompletableFuture.completedFuture(
          List.of(
              new Result(
                  VIGIL,
                  DATES,
                  new Edition(2026, complete, 2),
                  List.of(new ActivityResult(derby, List.of(), 5)))));
    }
  }
}
