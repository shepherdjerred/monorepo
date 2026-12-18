package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;

/**
 * Repository-owned {@code kicks.yml}: the limits of the three vanilla kicks The Storm forgives.
 * Every value is required; there are no defaults.
 *
 * @param bedrockExplosionWindowMillis how long after an explosion hits a Bedrock player a
 *     floating-too-long kick is cancelled. Vanilla kicks after 80 floating ticks (4 s), so a window
 *     of 4 s or less could never apply.
 * @param creativeSpamCeiling how many spam kicks in a row the creative world forgives before the
 *     next one goes through
 * @param creativeSpamBurstGapMillis how long without a spam kick ends a burst and resets the
 *     ceiling count
 */
public record KickExemptionConfig(
    long bedrockExplosionWindowMillis, int creativeSpamCeiling, long creativeSpamBurstGapMillis) {

  /** Vanilla's floating limit: a player is kicked once it has floated for more than 80 ticks. */
  static final long VANILLA_FLOATING_LIMIT_MILLIS = 4_000L;

  static final long MAX_EXPLOSION_WINDOW_MILLIS = 15_000L;
  static final int MAX_SPAM_CEILING = 10_000;
  static final long MAX_BURST_GAP_MILLIS = 60_000L;

  public KickExemptionConfig {
    if (bedrockExplosionWindowMillis <= VANILLA_FLOATING_LIMIT_MILLIS
        || bedrockExplosionWindowMillis > MAX_EXPLOSION_WINDOW_MILLIS) {
      throw new IllegalArgumentException(
          "bedrockExplosionWindowMillis must be above "
              + VANILLA_FLOATING_LIMIT_MILLIS
              + " (vanilla's floating limit) and at most "
              + MAX_EXPLOSION_WINDOW_MILLIS);
    }
    if (creativeSpamCeiling < 1 || creativeSpamCeiling > MAX_SPAM_CEILING) {
      throw new IllegalArgumentException("creativeSpamCeiling must be 1.." + MAX_SPAM_CEILING);
    }
    if (creativeSpamBurstGapMillis < 1 || creativeSpamBurstGapMillis > MAX_BURST_GAP_MILLIS) {
      throw new IllegalArgumentException(
          "creativeSpamBurstGapMillis must be 1.." + MAX_BURST_GAP_MILLIS);
    }
  }

  public Duration bedrockExplosionWindow() {
    return Duration.ofMillis(bedrockExplosionWindowMillis);
  }

  public Duration creativeSpamBurstGap() {
    return Duration.ofMillis(creativeSpamBurstGapMillis);
  }
}
