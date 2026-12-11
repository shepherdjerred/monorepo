package com.shepherdjerred.thestorm.shops.domain.trade;

import com.shepherdjerred.thestorm.shops.domain.price.ShopCurrency;
import java.util.UUID;

/** Where a trade happened. */
public sealed interface TradeSite {
  ShopCurrency currency();

  /** A player's chest shop; the owner hears about it. */
  record Chest(long shopId, UUID owner, OwnerKind ownerKind) implements TradeSite {
    public Chest(long shopId, UUID owner) {
      this(shopId, owner, OwnerKind.PLAYER);
    }

    @Override
    public ShopCurrency currency() {
      return ShopCurrency.CRYSTALS;
    }
  }

  enum OwnerKind {
    PLAYER,
    TOWN,
    UNKNOWN
  }

  /** An admin sign shop, trading with the server. */
  record Admin(long shopId) implements TradeSite {
    @Override
    public ShopCurrency currency() {
      return ShopCurrency.CRYSTALS;
    }
  }

  /** An NPC catalog, trading with the server. */
  record Catalog(String catalogId, ShopCurrency currency) implements TradeSite {}
}
