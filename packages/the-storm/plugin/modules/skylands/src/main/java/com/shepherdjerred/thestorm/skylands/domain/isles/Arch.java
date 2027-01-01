package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * A natural stone bridge between two islands.
 *
 * @param rise how far it bows above its feet
 */
record Arch(Foot near, Foot far, double thick, double rise) {
  /**
   * @param along distance from the centre of the near island
   * @param ground height of the ground it stands on
   */
  record Foot(Island island, double along, double ground) {}
}
