package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

final class TownVisitDetailsTest {

  private static final UUID TOWN = new UUID(1, 1);
  private static final TownVisitsRead.Visits COUNTED =
      new TownVisitsRead.Visits(
          Instant.parse("2026-12-02T18:00:00Z"),
          List.of(
              new TownVisitsRead.Week(LocalDate.of(2026, 11, 30), Map.of(TOWN, 6)),
              new TownVisitsRead.Week(LocalDate.of(2026, 12, 7), Map.of())));

  @Test
  void everyFinishedWeekIsItsOwnEvent() {
    assertThat(read(true))
        .containsExactly(
            new DetailsWire.TownVisits(
                "2026-11-30",
                "2026-12-02T18:00:00Z",
                List.of(new DetailsWire.TownVisit(TOWN.toString(), 6))),
            new DetailsWire.TownVisits("2026-12-07", "2026-12-02T18:00:00Z", List.of()));
  }

  @Test
  void anOlderStatsGetsNothing() {
    assertThat(read(false)).isEmpty();
  }

  private static List<Object> read(boolean supported) {
    var details =
        new TownVisitDetails(
            () -> CompletableFuture.completedFuture(COUNTED),
            () -> CompletableFuture.completedFuture(supported));
    return details.streams().getFirst().read().get().join().stream()
        .<Object>map(DetailStream.Row::value)
        .toList();
  }
}
