package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.shops.domain.price.ShopCurrency;

/** The economy currency each {@link ShopCurrency} is, and back. */
public final class ShopCurrencies {

  private ShopCurrencies() {}

  /** The ledger currency {@code currency} pays in. */
  public static CurrencyId of(ShopCurrency currency) {
    return switch (currency) {
      case CRYSTALS -> CurrencyId.CRYSTALS;
      case VIGIL_EMBERS -> CurrencyId.VIGIL_EMBERS;
      case FROST_MARKS -> CurrencyId.FROST_MARKS;
      case HEART_CHARMS -> CurrencyId.HEART_CHARMS;
      case LUCKY_CLOVERS -> CurrencyId.LUCKY_CLOVERS;
      case THAW_BLOSSOMS -> CurrencyId.THAW_BLOSSOMS;
      case BLOOM_PETALS -> CurrencyId.BLOOM_PETALS;
      case SUN_MOTES -> CurrencyId.SUN_MOTES;
      case SKYFIRE_SPARKS -> CurrencyId.SKYFIRE_SPARKS;
      case TIDE_PEARLS -> CurrencyId.TIDE_PEARLS;
      case HARVEST_SHEAVES -> CurrencyId.HARVEST_SHEAVES;
      case LANTERN_SWEETS -> CurrencyId.LANTERN_SWEETS;
      case HEARTH_CRUMBS -> CurrencyId.HEARTH_CRUMBS;
    };
  }

  /** {@code amount} of {@code currency}. */
  public static Money money(ShopCurrency currency, long amount) {
    return Money.of(of(currency), amount);
  }

  /**
   * The shop currency that pays in {@code currency}.
   *
   * @throws IllegalArgumentException if shops never trade in {@code currency}
   */
  public static ShopCurrency from(CurrencyId currency) {
    return switch (currency) {
      case CRYSTALS -> ShopCurrency.CRYSTALS;
      case VIGIL_EMBERS -> ShopCurrency.VIGIL_EMBERS;
      case FROST_MARKS -> ShopCurrency.FROST_MARKS;
      case HEART_CHARMS -> ShopCurrency.HEART_CHARMS;
      case LUCKY_CLOVERS -> ShopCurrency.LUCKY_CLOVERS;
      case THAW_BLOSSOMS -> ShopCurrency.THAW_BLOSSOMS;
      case BLOOM_PETALS -> ShopCurrency.BLOOM_PETALS;
      case SUN_MOTES -> ShopCurrency.SUN_MOTES;
      case SKYFIRE_SPARKS -> ShopCurrency.SKYFIRE_SPARKS;
      case TIDE_PEARLS -> ShopCurrency.TIDE_PEARLS;
      case HARVEST_SHEAVES -> ShopCurrency.HARVEST_SHEAVES;
      case LANTERN_SWEETS -> ShopCurrency.LANTERN_SWEETS;
      case HEARTH_CRUMBS -> ShopCurrency.HEARTH_CRUMBS;
      case SND_CREDITS ->
          throw new IllegalArgumentException("shops never trade in " + currency.key());
    };
  }
}
