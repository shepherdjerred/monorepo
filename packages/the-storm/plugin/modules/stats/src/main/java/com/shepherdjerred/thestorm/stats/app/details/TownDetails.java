package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** Towns, camps and nations: members, land, and claims and joins per day. */
public final class TownDetails {
  private static final Duration PERIOD = Duration.ofMinutes(15);

  public List<DetailStream<?>> streams() {
    return List.of(
        DetailStream.whole(DetailsWire.TOWN_DETAILS, PERIOD, this::readTowns),
        new DetailStream<>(
            DetailsWire.TOWN_DAYS,
            PERIOD,
            this::readDays,
            new Pages<>(DetailsWire.MAX_TOWN_DAYS, DetailsWire.TownDays::new)));
  }

  /**
   * PLUG-IN POINT A5 (towns). Return one row with every town, camp and nation, leaving out towns in
   * historical custody.
   */
  private CompletableFuture<List<Row<DetailsWire.TownDetails>>> readTowns() {
    return DetailStream.notCollected();
  }

  /** PLUG-IN POINT A5 (claims and joins per day). Return a row per town and Pacific day. */
  private CompletableFuture<List<Row<DetailsWire.TownDay>>> readDays() {
    return DetailStream.notCollected();
  }
}
