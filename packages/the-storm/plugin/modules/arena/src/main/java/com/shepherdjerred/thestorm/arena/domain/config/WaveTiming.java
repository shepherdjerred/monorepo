package com.shepherdjerred.thestorm.arena.domain.config;

import java.time.Duration;

/**
 * The pace of a game.
 *
 * @param pauses intermission pauses between waves
 * @param timeout if a wave is not cleared this long after it starts, the next wave comes anyway
 *     (the final wave has no timeout)
 * @param entityCap the most arena mobs alive at once; the rest of a wave waits its turn
 */
public record WaveTiming(Pauses pauses, Duration timeout, int entityCap) {

  /**
   * Intermission pauses between waves.
   *
   * @param firstWave the pause between the gates opening and wave 1
   * @param between the pause between clearing a wave and the next one
   * @param perkPick the longer pause after a wave that hands out Care Packages
   */
  public record Pauses(Duration firstWave, Duration between, Duration perkPick) {
    public Pauses {
      if (firstWave.isNegative() || between.isNegative()) {
        throw new IllegalArgumentException("pauses must not be negative");
      }
      if (perkPick.compareTo(between) < 0) {
        throw new IllegalArgumentException("perkPick must be at least as long as between");
      }
    }
  }

  public WaveTiming {
    if (timeout.compareTo(Duration.ofSeconds(30)) < 0) {
      throw new IllegalArgumentException("timeout must be at least 30 seconds: " + timeout);
    }
    if (entityCap < 1 || entityCap > 300) {
      throw new IllegalArgumentException("entityCap must be 1-300: " + entityCap);
    }
  }

  public Duration firstWave() {
    return pauses.firstWave();
  }

  public Duration between() {
    return pauses.between();
  }

  public Duration perkPick() {
    return pauses.perkPick();
  }
}
