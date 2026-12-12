package com.shepherdjerred.thestorm.shops.domain.price;

import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;

/** Converts legacy player and town listings to the rebased crystal prices. */
public final class ShopPriceRebalance {
  private ShopPriceRebalance() {}

  public static SignShop convert(SignShop shop) {
    if (shop.isAdmin()) return shop;
    var prices = shop.prices();
    return shop.withPrices(
        new ShopPrices(
            prices.buy().map(ShopPriceRebalance::convert),
            prices.sell().map(ShopPriceRebalance::convert)));
  }

  private static Price convert(Price price) {
    // Nearest whole crystal at 40%, with a minimum of one for an offered direction.
    return Price.of(Math.max(1, (price.crystals() * 2 + 2) / 5));
  }
}
