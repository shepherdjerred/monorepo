package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;
import java.util.Optional;

/** Which hunt tiers a find completes. */
public final class HuntRules {

  private HuntRules() {}

  /** The tiers passed when a player's finds go from {@code before} to {@code after}. */
  public static List<HuntTier> reached(List<HuntTier> tiers, int before, int after) {
    return tiers.stream().filter(tier -> tier.finds() > before && tier.finds() <= after).toList();
  }

  /** The next tier still ahead of {@code finds}. */
  public static Optional<HuntTier> next(List<HuntTier> tiers, int finds) {
    return tiers.stream().filter(tier -> tier.finds() > finds).findFirst();
  }
}
