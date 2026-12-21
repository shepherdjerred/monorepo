package com.shepherdjerred.thestorm.snd.domain.kit;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;

/** The kind of kit a player wants to browse, independent of its price and complexity. */
public enum KitCategory {
  CLASSIC(SndCopy.kitBrowserCategoryClassic()),
  RANGED(SndCopy.kitBrowserCategoryRanged()),
  TACTICAL(SndCopy.kitBrowserCategoryTactical());

  private final String displayName;

  KitCategory(String displayName) {
    this.displayName = displayName;
  }

  public String displayName() {
    return displayName;
  }
}
