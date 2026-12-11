package com.shepherdjerred.thestorm.shops.domain.trade;

import com.shepherdjerred.thestorm.shops.domain.price.ShopCurrency;
import java.util.UUID;

/** Where a trade happened. */
public sealed interface TradeSite {

  /** What the trade was paid in. */
  ShopCurrency currency();

  /** A player's chest shop; the owner hears about it. */
  record Chest(long shopId, UUID owner) implements TradeSite {
    @Override
    public ShopCurrency currency() {
      return ShopCurrency.CRYSTALS;
    }
  }

  /** An admin sign shop, trading with the server. */
  record Admin(long shopId) implements TradeSite {
    @Override
    public ShopCurrency currency() {
      return ShopCurrency.CRYSTALS;
    }
  }

  /** An NPC catalog, trading with the server in the catalog's currency. */
  record Catalog(String catalogId, ShopCurrency currency) implements TradeSite {}
}
