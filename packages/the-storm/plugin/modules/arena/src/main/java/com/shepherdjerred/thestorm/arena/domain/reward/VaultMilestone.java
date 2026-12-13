package com.shepherdjerred.thestorm.arena.domain.reward;

/**
 * A wave that pays a flat daily crystal bonus when cleared.
 *
 * @param wave the milestone wave
 * @param crystals the bonus, independent of difficulty
 */
public record VaultMilestone(int wave, long crystals) {

  public VaultMilestone {
    if (wave < 1) {
      throw new IllegalArgumentException("wave must be at least 1: " + wave);
    }
    if (crystals < 1) {
      throw new IllegalArgumentException("daily bonus must be positive: " + crystals);
    }
  }
}
