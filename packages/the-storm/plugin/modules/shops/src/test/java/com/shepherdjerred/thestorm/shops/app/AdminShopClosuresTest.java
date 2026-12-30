package com.shepherdjerred.thestorm.shops.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.shops.domain.price.ShopPrices;
import com.shepherdjerred.thestorm.shops.domain.shop.BlockPos;
import com.shepherdjerred.thestorm.shops.domain.shop.ItemFingerprint;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import java.lang.reflect.Proxy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

final class AdminShopClosuresTest {
  private final ShopRegistry registry = new ShopRegistry(List.of(), 2);
  private final List<String> logged = new ArrayList<>();

  @Test
  void goodsReservedForPlayersCloseUnderOneLineAndStaySilentWhenAlreadyClosed() {
    registry.add(admin(1, "diamond", ShopPrices.buyOnly(500)));
    registry.add(admin(2, "diamond_block", ShopPrices.buyOnly(500)));

    assertThat(closures().closeAll()).hasSize(2);

    assertThat(registry.closed()).containsOnlyKeys(1L, 2L);
    assertThat(logged).containsExactly("info");

    logged.clear();
    assertThat(closures().closeAll()).hasSize(2);
    assertThat(logged).isEmpty();
  }

  @Test
  void aPriceLoopLogsAWarningOnceAndNeverErrors() {
    registry.add(admin(1, "coal", ShopPrices.buyOnly(1)));
    registry.add(admin(2, "coal", ShopPrices.sellOnly(60)));

    var first = closures().closeAll();
    assertThat(first).isNotEmpty();
    assertThat(logged).isNotEmpty().containsOnly("warn");

    logged.clear();
    assertThat(closures().closeAll()).containsExactlyElementsOf(first);
    assertThat(logged).isEmpty();
  }

  private AdminShopClosures closures() {
    return new AdminShopClosures(registry, new ServerOffers(List.of(), registry), recorder());
  }

  /** Records only the level of each line. */
  private Logger recorder() {
    return (Logger)
        Proxy.newProxyInstance(
            Logger.class.getClassLoader(),
            new Class<?>[] {Logger.class},
            (proxy, method, arguments) -> {
              logged.add(method.getName());
              return null;
            });
  }

  private static SignShop admin(long id, String item, ShopPrices prices) {
    return new SignShop(
        id,
        new BlockPos(new UUID(0, 1), (int) id, 64, 0),
        Optional.empty(),
        new ShopOwner.Admin(false),
        1,
        prices,
        Optional.of(new ItemFingerprint(item, "dGVtcGxhdGU=", true)),
        Instant.EPOCH);
  }
}
