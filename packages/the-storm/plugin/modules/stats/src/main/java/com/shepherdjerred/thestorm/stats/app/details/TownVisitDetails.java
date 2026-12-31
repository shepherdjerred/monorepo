package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** How many people visited each town in every finished week. */
public final class TownVisitDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  private final TownVisitsRead visits;
  private final Supplier<CompletableFuture<Boolean>> supported;

  /**
   * {@code supported} says whether storm-stats takes visits. One without them refuses the event.
   */
  public TownVisitDetails(TownVisitsRead visits, Supplier<CompletableFuture<Boolean>> supported) {
    this.visits = visits;
    this.supported = supported;
  }

  public List<DetailStream<?>> streams() {
    return List.of(DetailStream.whole(DetailsWire.TOWN_VISITS, PERIOD, this::read));
  }

  private CompletableFuture<List<Row<DetailsWire.TownVisits>>> read() {
    return supported
        .get()
        .thenCompose(accepted ->
            accepted
                ? visits.finishedWeeks().thenApply(TownVisitDetails::rows)
                : DetailStream.notCollected());
  }

  /** A week where no town had enough visitors is sent too, so it doesn't look uncounted. */
  private static List<Row<DetailsWire.TownVisits>> rows(TownVisitsRead.Visits counted) {
    return counted.weeks().stream()
        .map(week ->
            new Row<>(
                week.start().toString(),
                new DetailsWire.TownVisits(
                    week.start().toString(), counted.since().toString(), towns(week))))
        .toList();
  }

  private static List<DetailsWire.TownVisit> towns(TownVisitsRead.Week week) {
    return week.visitors().entrySet().stream()
        .sorted(Map.Entry.comparingByKey())
        .map(town -> new DetailsWire.TownVisit(town.getKey().toString(), town.getValue()))
        .toList();
  }
}
