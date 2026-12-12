package com.shepherdjerred.thestorm.shops.domain.price;

/**
 * What a shop's prices are paid in. Chest and admin shops always trade crystals; a catalog names
 * its currency.
 */
public enum ShopCurrency {

  /** Crystals, The Storm's survival currency. */
  CRYSTALS,

  /** Festival Tokens, earned from seasonal events and spent in event shops. */
  FESTIVAL_TOKENS
}
