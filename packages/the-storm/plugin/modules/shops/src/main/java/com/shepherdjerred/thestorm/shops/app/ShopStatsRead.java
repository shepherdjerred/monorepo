package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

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

  /** Who a listed shop trades for. */
  enum OwnerKind {
    PLAYER,
    TOWN,
    ADMIN
  }

  /**
   * A shop's owner. The id is the player's or town's, or null for an admin shop, and the sign name
   * was stored when the shop was made.
   */
  record ListingOwner(OwnerKind kind, @Nullable UUID id, String signName) {}

  /** What one trade moves. {@code special} marks an enchanted, named or otherwise changed item. */
  record ListingItem(String material, boolean special, int quantity) {}

  /** Crystal prices for one trade; null when the shop does not offer that side. */
  record ListingPrices(@Nullable Long buy, @Nullable Long sell) {}

  /** A shop's offer, without where it stands. */
  record Listing(long shopId, ListingOwner owner, ListingItem item, ListingPrices prices) {}

  /**
   * Every shop open for trade with its item set, by shop id. Leaves out closed shops and shops
   * imported from older maps.
   */
  CompletableFuture<List<Listing>> listings();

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
