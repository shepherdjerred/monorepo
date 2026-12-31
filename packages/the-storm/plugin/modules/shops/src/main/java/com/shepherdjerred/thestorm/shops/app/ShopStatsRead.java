package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only analytics over player shops and trade history for other modules. */
public interface ShopStatsRead extends RecordedNames {

  /** Player-owned, non-self chest trades; unidentified historical owners are excluded. */
  record Progress(
      int customerTrades,
      int merchantTrades,
      boolean bought,
      boolean sold,
      int partners,
      int materials,
      int merchants) {}

  CompletableFuture<Progress> progress(UUID player);

  /** Aggregated trade activity for one item material in a window. */
  record MarketItemRow(
      String material,
      int trades,
      long quantity,
      long volume,
      long avgPrice,
      int buyCount,
      int sellCount) {}

  /** Aggregated chest-shop activity for one shop owner in a window. */
  record MerchantRow(UUID ownerUuid, int shopsCount, int trades, long revenue) {}

  /** Summary of shop inventory and recent trade activity across a window. */
  record MarketPulse(
      int windowDays,
      int activeChestShops,
      int totalTrades,
      long totalVolume,
      List<MarketItemRow> topItems,
      List<MerchantRow> topMerchants) {

    public MarketPulse {
      topItems = List.copyOf(topItems);
      topMerchants = List.copyOf(topMerchants);
    }
  }

  /** Count of active player chest shops owned by {@code player}. */
  CompletableFuture<Integer> ownerShopCount(UUID player);

  /**
   * Like {@link #ownerShopCount}, for public statistics: shops imported from older maps are left
   * out.
   */
  CompletableFuture<Integer> currentShopCount(UUID player);

  /**
   * Reads active chest shop counts and trade summaries since {@code since}. Shops imported from
   * older maps are not counted as active.
   */
  CompletableFuture<MarketPulse> marketPulse(
      Instant since, int windowDays, int itemLimit, int merchantLimit);
}
