package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.shops.domain.shop.CreationProblem;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;

/** Closes the admin shops that the server's own offers no longer allow. */
final class AdminShopClosures {
  private final ShopRegistry registry;
  private final ServerOffers offers;
  private final Logger logger;

  AdminShopClosures(ShopRegistry registry, ServerOffers offers, Logger logger) {
    this.registry = registry;
    this.offers = offers;
    this.logger = logger;
  }

  /**
   * Closes every disallowed admin shop and returns them. A price loop is a catalog mistake, so each
   * newly closed one logs a warning once. Goods reserved for player shops are a standing rule: they
   * share one line when first closed.
   */
  List<SignShop> closeAll() {
    var closed = new ArrayList<SignShop>();
    var playerTradeOnly = new ArrayList<Long>();
    for (var shop : registry.all()) {
      offers
          .check(shop)
          .ifPresent(problem -> {
            var why = problem.describe();
            if (registry.closure(shop.id()).isEmpty()) {
              registry.close(shop.id(), why);
              if (problem instanceof CreationProblem.PlayerTradeOnly) {
                playerTradeOnly.add(shop.id());
              } else {
                logger.warn("Closed admin shop {} at {}: {}", shop.id(), shop.sign(), why);
              }
            }
            closed.add(shop);
          });
    }
    if (!playerTradeOnly.isEmpty()) {
      logger.info(
          "Closed {} admin shops whose goods trade only in player shops: {}",
          playerTradeOnly.size(),
          playerTradeOnly);
    }
    return List.copyOf(closed);
  }
}
