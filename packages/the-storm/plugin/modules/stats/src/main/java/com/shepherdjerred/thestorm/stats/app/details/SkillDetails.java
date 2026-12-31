package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/**
 * Specializations and track promotions. Skill levels are not here: storm-stats keeps them daily
 * from the player snapshots it already gets.
 */
public final class SkillDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  public List<DetailStream<?>> streams() {
    return List.of(
        new DetailStream<>(
            DetailsWire.PLAYER_SPECIALIZATIONS,
            PERIOD,
            this::readSpecializations,
            new Pages<>(DetailsWire.MAX_PLAYERS, DetailsWire.PlayerSpecializations::new)),
        new DetailStream<>(
            DetailsWire.TRACK_PROMOTIONS,
            PERIOD,
            this::readPromotions,
            new Pages<>(DetailsWire.MAX_TRACK_PROMOTIONS, DetailsWire.TrackPromotions::new)));
  }

  /**
   * PLUG-IN POINT A6 (specializations). Return a row per player, keyed by UUID. A player who
   * cleared every choice still needs a row, with an empty list.
   */
  private CompletableFuture<List<Row<DetailsWire.Specializations>>> readSpecializations() {
    return DetailStream.notCollected();
  }

  /**
   * PLUG-IN POINT A6 (track history). Return a row per {@code track:<track>:<level>} ledger row,
   * keyed by ledger id.
   */
  private CompletableFuture<List<Row<DetailsWire.TrackPromotion>>> readPromotions() {
    return DetailStream.notCollected();
  }
}
