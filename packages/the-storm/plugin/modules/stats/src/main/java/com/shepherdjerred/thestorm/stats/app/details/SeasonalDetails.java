package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** The yearly seasonal events, and the results of each time one ran. */
public final class SeasonalDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  public List<DetailStream<?>> streams() {
    return List.of(
        DetailStream.whole(DetailsWire.SEASONAL_CALENDAR, PERIOD, this::readCalendar),
        DetailStream.whole(DetailsWire.SEASONAL_RESULT, PERIOD, this::readResults));
  }

  /** PLUG-IN POINT A8 (all 12 events). Return one row with every yearly event. */
  private CompletableFuture<List<Row<DetailsWire.SeasonalCalendar>>> readCalendar() {
    return DetailStream.notCollected();
  }

  /** PLUG-IN POINT A8 (results). Return a row per event and year, keyed by both. */
  private CompletableFuture<List<Row<DetailsWire.SeasonalResult>>> readResults() {
    return DetailStream.notCollected();
  }
}
