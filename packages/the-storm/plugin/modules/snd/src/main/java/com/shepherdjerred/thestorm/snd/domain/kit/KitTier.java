package com.shepherdjerred.thestorm.snd.domain.kit;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;

/**
 * How involved a kit is to play, shown in the kit menu and used by the weekly rotation, which
 * offers one or two {@link #BASIC} kits and fills the rest with {@link #MID} and {@link #ADVANCED}
 * ones.
 */
public enum KitTier {
  /** Plain gear or a single passive trick. */
  BASIC,
  /** An ability that changes how a fight or the bombs play. */
  MID,
  /** An ability that takes practice to use well. */
  ADVANCED;

  /** The dearest a {@link #BASIC} kit costs, in credits. */
  public static final int BASIC_MAX_PRICE = 120;

  /** The dearest a {@link #MID} kit costs, in credits. */
  public static final int MID_MAX_PRICE = 210;

  /** The tier a bought kit's price puts it in. */
  public static KitTier forPrice(int price) {
    if (price <= 0) {
      throw new IllegalArgumentException("only a bought kit's tier follows its price: " + price);
    }
    if (price <= BASIC_MAX_PRICE) {
      return BASIC;
    }
    return price <= MID_MAX_PRICE ? MID : ADVANCED;
  }

  /** The name shown in the menu. */
  public String displayName() {
    return switch (this) {
      case BASIC -> SndCopy.kitBrowserTierBasic();
      case MID -> SndCopy.kitBrowserTierMid();
      case ADVANCED -> SndCopy.kitBrowserTierAdvanced();
    };
  }
}
