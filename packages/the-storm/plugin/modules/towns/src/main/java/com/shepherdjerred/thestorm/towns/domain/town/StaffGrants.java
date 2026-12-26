package com.shepherdjerred.thestorm.towns.domain.town;

import java.time.Instant;
import java.util.Optional;

/**
 * What staff have given one town or camp beyond the shared rules.
 *
 * @param bonusChunks chunks added to its claim limit; kept when a camp becomes a town
 * @param keptUntil the earliest a camp may lapse, whoever visits; always empty for a town
 */
public record StaffGrants(int bonusChunks, Optional<Instant> keptUntil) {

  /** The most extra chunks staff may give. */
  public static final int MAX_BONUS = 1_000;

  public static final StaffGrants NONE = new StaffGrants(0, Optional.empty());

  public StaffGrants {
    if (bonusChunks < 0 || bonusChunks > MAX_BONUS) {
      throw new IllegalArgumentException(
          "bonus chunks must be 0.." + MAX_BONUS + ": " + bonusChunks);
    }
  }

  StaffGrants withBonus(int chunks) {
    return new StaffGrants(chunks, keptUntil);
  }

  StaffGrants until(Instant at) {
    return new StaffGrants(bonusChunks, Optional.of(at));
  }

  /** What a camp keeps when it becomes a town. */
  StaffGrants chartered() {
    return new StaffGrants(bonusChunks, Optional.empty());
  }
}
