package com.shepherdjerred.thestorm.towns.domain.parcel;

/** Historical holdings never consume a player's new rental allowance or town claims. */
public enum ParcelKind {
  HERITAGE,
  PERMANENT_SHOP,
  RENTAL_SHOP;

  /** Rentals are let in the current world; every other holding was built before it. */
  public boolean fromOlderMap() {
    return this != RENTAL_SHOP;
  }

  public boolean isShop() {
    return this == PERMANENT_SHOP || this == RENTAL_SHOP;
  }
}
