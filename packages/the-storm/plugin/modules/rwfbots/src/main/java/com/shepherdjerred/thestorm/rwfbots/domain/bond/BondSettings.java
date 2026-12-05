package com.shepherdjerred.thestorm.rwfbots.domain.bond;

/**
 * Tuning parameters for bot-player bonding, parsed from {@code rwfbots.yml}.
 *
 * @param proximityRadius distance in blocks within which bonded partners share a proximity aura
 * @param standRadius distance in blocks within which allied kills count toward a shared stand
 * @param standDecaySeconds seconds without an enemy kill before an active stand seals
 * @param assistWindowSeconds seconds within which both partners damaging an enemy counts as a
 *     shared kill
 * @param saveWindowSeconds seconds within which killing an enemy who hurt a low-health partner
 *     counts as a clutch save
 * @param saveHealthThreshold maximum remaining HP of the saved partner for a clutch save
 * @param maxReturningSlots maximum returning bonded bots prioritized in one match draft
 * @param maxMemoriesPerPair maximum episodic memories retained per player-personality pair
 */
public record BondSettings(
    double proximityRadius,
    double standRadius,
    int standDecaySeconds,
    int assistWindowSeconds,
    int saveWindowSeconds,
    double saveHealthThreshold,
    int maxReturningSlots,
    int maxMemoriesPerPair) {

  /** Default settings matching the shipped {@code rwfbots.yml}. */
  public static final BondSettings DEFAULT = new BondSettings(12.0, 16.0, 25, 8, 5, 6.0, 2, 5);

  private static final long TICKS_PER_SECOND = 20L;

  public BondSettings {
    requirePositiveFinite("proximityRadius", proximityRadius);
    requirePositiveFinite("standRadius", standRadius);
    requireAtLeast("standDecaySeconds", standDecaySeconds, 1);
    requireAtLeast("assistWindowSeconds", assistWindowSeconds, 1);
    requireAtLeast("saveWindowSeconds", saveWindowSeconds, 1);
    if (!Double.isFinite(saveHealthThreshold)
        || saveHealthThreshold <= 0
        || saveHealthThreshold > 20) {
      throw new IllegalArgumentException(
          "saveHealthThreshold must be in (0, 20]: " + saveHealthThreshold);
    }
    requireAtLeast("maxReturningSlots", maxReturningSlots, 0);
    requireAtLeast("maxMemoriesPerPair", maxMemoriesPerPair, 1);
  }

  /** Stand decay duration in server ticks. */
  public long standDecayTicks() {
    return standDecaySeconds * TICKS_PER_SECOND;
  }

  /** Shared-kill assist window in server ticks. */
  public long assistWindowTicks() {
    return assistWindowSeconds * TICKS_PER_SECOND;
  }

  /** Clutch-save revenge window in server ticks. */
  public long saveWindowTicks() {
    return saveWindowSeconds * TICKS_PER_SECOND;
  }

  private static void requirePositiveFinite(String name, double value) {
    if (!Double.isFinite(value) || value <= 0) {
      throw new IllegalArgumentException(name + " must be positive and finite: " + value);
    }
  }

  private static void requireAtLeast(String name, int value, int min) {
    if (value < min) {
      throw new IllegalArgumentException(name + " must be at least " + min + ": " + value);
    }
  }
}
