package com.shepherdjerred.thestorm.sndbots.app;

/** When what is done every so many ticks is due again. */
final class Cadence {

  /** When something last ran that has not run yet. */
  static final long NEVER = Long.MIN_VALUE;

  private Cadence() {}

  /** Whether a layer last run at {@code last} is due at {@code tick} with {@code period}. */
  static boolean due(long last, long tick, int period) {
    return last == NEVER || tick - last >= period;
  }

  /**
   * The latest grid point at or before {@code tick} for a bot in {@code slot}: layers run when
   * {@code (tick + slot) % period == 0}, so bots with different slots think on different ticks.
   */
  static long aligned(long tick, int slot, int period) {
    return tick - Math.floorMod(tick + slot, period);
  }
}
