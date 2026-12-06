package com.shepherdjerred.thestorm.rwf.domain.kit;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;

/** The kind of kit a player wants to browse, independent of its price and complexity. */
public enum KitCategory {
  CLASSIC(RwfCopy.kitBrowserCategoryClassic()),
  RANGED(RwfCopy.kitBrowserCategoryRanged()),
  TACTICAL(RwfCopy.kitBrowserCategoryTactical());

  private final String displayName;

  KitCategory(String displayName) {
    this.displayName = displayName;
  }

  public String displayName() {
    return displayName;
  }
}
