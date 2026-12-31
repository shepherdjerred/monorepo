package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** Ores and blocks mined by type, and what chest shops ask for. */
public final class MiningAndShopDetails {
  private static final Duration MINING_PERIOD = Duration.ofHours(6);
  private static final Duration SHOP_PERIOD = Duration.ofHours(1);

  public List<DetailStream<?>> streams() {
    return List.of(
        new DetailStream<>(
            DetailsWire.PLAYER_MINING,
            MINING_PERIOD,
            this::readMining,
            new Pages<>(DetailsWire.MAX_PLAYERS, DetailsWire.PlayerMining::new)),
        DetailStream.whole(DetailsWire.SHOP_LISTINGS, SHOP_PERIOD, this::readShops));
  }

  /**
   * PLUG-IN POINT A7 (ores and blocks by type). Return a row per player, keyed by UUID. A reset
   * erases vanilla files after the module resets, so leave out a player whose reset has not
   * finished.
   */
  private CompletableFuture<List<Row<DetailsWire.Mining>>> readMining() {
    return DetailStream.notCollected();
  }

  /** PLUG-IN POINT A7 (listed shop prices). Return one row with every active chest shop. */
  private CompletableFuture<List<Row<DetailsWire.ShopListings>>> readShops() {
    return DetailStream.notCollected();
  }
}
