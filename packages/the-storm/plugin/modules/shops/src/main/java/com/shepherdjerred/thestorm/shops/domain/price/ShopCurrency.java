package com.shepherdjerred.thestorm.shops.domain.price;

/**
 * What a shop's prices are paid in. Chest and admin shops always trade crystals; a catalog names
 * its currency.
 */
public enum ShopCurrency {

  /** Crystals, The Storm's survival currency. */
  CRYSTALS,

  /** Vigil Embers, Winter Vigil's currency. */
  VIGIL_EMBERS,

  /** Frost Marks, Deep Freeze's currency. */
  FROST_MARKS,

  /** Heart Charms, Heartstorm's currency. */
  HEART_CHARMS,

  /** Lucky Clovers, Green Gale's currency. */
  LUCKY_CLOVERS,

  /** Thaw Blossoms, Thaw Festival's currency. */
  THAW_BLOSSOMS,

  /** Bloom Petals, Bloomstorm's currency. */
  BLOOM_PETALS,

  /** Sun Motes, Solstice's currency. */
  SUN_MOTES,

  /** Skyfire Sparks, Skyfire's currency. */
  SKYFIRE_SPARKS,

  /** Tide Pearls, Deepwater Derby's currency. */
  TIDE_PEARLS,

  /** Harvest Sheaves, Harvest Moon's currency. */
  HARVEST_SHEAVES,

  /** Lantern Sweets, Stormnight's currency. */
  LANTERN_SWEETS,

  /** Hearth Crumbs, Hearthfeast's currency. */
  HEARTH_CRUMBS
}
