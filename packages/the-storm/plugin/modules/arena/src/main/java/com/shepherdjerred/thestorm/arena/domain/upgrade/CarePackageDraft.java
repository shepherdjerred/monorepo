package com.shepherdjerred.thestorm.arena.domain.upgrade;

import java.util.List;

/**
 * One pending care package waiting for a fighter to pick from.
 *
 * @param wave the cleared wave that awarded this package
 * @param tier the tier rolled for this package
 * @param options the three distinct options shown in the draft menu
 */
public record CarePackageDraft(int wave, CarePackageTier tier, List<CarePackagePerk> options) {
  public static final int CHOICES = 3;

  public CarePackageDraft {
    if (wave < 1) {
      throw new IllegalArgumentException("wave must be positive: " + wave);
    }
    options = List.copyOf(options);
    if (options.isEmpty() || options.size() > CHOICES) {
      throw new IllegalArgumentException("draft must offer 1-" + CHOICES + " options: " + options);
    }
  }
}
