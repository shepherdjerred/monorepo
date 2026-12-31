package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.NameFallbacks;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** The yearly seasonal events, and the results of each time one ran. */
public final class SeasonalDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  private final SeasonalStatsRead seasonal;
  private final Supplier<CompletableFuture<NameFallbacks.Names>> names;
  private final Supplier<CompletableFuture<Boolean>> resultsSupported;

  /** An older storm-stats refuses results, since it doesn't know milestones and prized places. */
  public SeasonalDetails(
      SeasonalStatsRead seasonal,
      Supplier<CompletableFuture<NameFallbacks.Names>> names,
      Supplier<CompletableFuture<Boolean>> resultsSupported) {
    this.seasonal = seasonal;
    this.names = names;
    this.resultsSupported = resultsSupported;
  }

  public List<DetailStream<?>> streams() {
    return List.of(
        DetailStream.whole(DetailsWire.SEASONAL_CALENDAR, PERIOD, this::readCalendar),
        DetailStream.whole(DetailsWire.SEASONAL_RESULT, PERIOD, this::readResults));
  }

  private CompletableFuture<List<Row<DetailsWire.SeasonalCalendar>>> readCalendar() {
    var events =
        seasonal.calendar().stream()
            .map(event ->
                new DetailsWire.CalendarEvent(
                    event(event.meta(), event.dates()),
                    event.activities().stream()
                        .map(activity ->
                            new SeasonalWire.ActivityHeader(
                                activity.id(), activity.name(), activity.kind()))
                        .toList()))
            .toList();
    return CompletableFuture.completedFuture(
        List.of(new Row<>("calendar", new DetailsWire.SeasonalCalendar(events))));
  }

  private CompletableFuture<List<Row<DetailsWire.SeasonalResult>>> readResults() {
    return resultsSupported
        .get()
        .thenCompose(supported ->
            supported
                ? seasonal.results().thenCombine(names.get(), SeasonalDetails::rows)
                : DetailStream.notCollected());
  }

  /**
   * Stats keeps the first complete result for good, so one waits for the next read when some names
   * couldn't be read. A named player would otherwise lose their place.
   */
  private static List<Row<DetailsWire.SeasonalResult>> rows(
      List<SeasonalStatsRead.Result> results, NameFallbacks.Names names) {
    return results.stream()
        .filter(result -> names.everySourceRead() || !result.edition().complete())
        .map(result -> {
          var edition = result.edition();
          return new Row<>(
              result.meta().id() + "/" + edition.year(),
              new DetailsWire.SeasonalResult(
                  event(result.meta(), result.dates()),
                  new DetailsWire.SeasonalEdition(
                      edition.year(), edition.complete(), edition.participants()),
                  result.activities().stream()
                      .map(activity -> activity(activity, names.byPlayer()))
                      .toList()));
        })
        .toList();
  }

  /** Stats never shows unknown players, so a standing without a name is left out. */
  private static DetailsWire.SeasonalActivityResult activity(
      SeasonalStatsRead.ActivityResult result, Map<UUID, String> names) {
    var activity = SeasonalWire.toActivity(result.activity(), names);
    var named =
        activity.leaders().stream()
            .filter(standing -> !standing.name().equals(PlayerNames.UNKNOWN))
            .toList();
    return new DetailsWire.SeasonalActivityResult(
        new SeasonalWire.ActivitySnapshot(activity.header(), activity.totals(), named),
        new DetailsWire.SeasonalRewards(result.milestones(), result.prizedPlaces()));
  }

  private static DetailsWire.SeasonalEvent event(
      SeasonalStatsRead.EventMeta meta, SeasonalStatsRead.Dates dates) {
    return new DetailsWire.SeasonalEvent(
        new SeasonalWire.EventHeader(meta.id(), meta.title(), meta.theme(), meta.currency()),
        new DetailsWire.SeasonalDates(dates.firstDay(), dates.lastDay()));
  }
}
