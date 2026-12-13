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
      case FESTIVAL_TOKENS -> CurrencyId.FESTIVAL_TOKENS;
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
      case FESTIVAL_TOKENS -> ShopCurrency.FESTIVAL_TOKENS;
      case RWF_CREDITS ->
          throw new IllegalArgumentException("shops never trade in " + currency.key());
    };
  }
}
