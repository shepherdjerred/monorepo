package com.shepherdjerred.thestorm.skyplay.domain.fishing;

import java.util.Locale;

/** The fish that live only under Skylands. The id is written on items, so it never changes. */
public enum SkyFish {
  CLOUD_MINNOW,
  GALEFIN,
  STORMRAY,
  MOONJELLY;

  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }
}
