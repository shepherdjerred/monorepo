package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.util.List;
import java.util.Locale;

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
 * @param trustedFloating the playtime-scaled allowance of forgiven floating kicks
 */
public record KickExemptionConfig(
    long bedrockExplosionWindowMillis,
    int creativeSpamCeiling,
    long creativeSpamBurstGapMillis,
    TrustedFloating trustedFloating) {

  /** Vanilla's floating limit: a player is kicked once it has floated for more than 80 ticks. */
  static final long VANILLA_FLOATING_LIMIT_MILLIS = 4_000L;

  static final long MAX_EXPLOSION_WINDOW_MILLIS = 15_000L;
  static final int MAX_SPAM_CEILING = 10_000;
  static final long MAX_BURST_GAP_MILLIS = 60_000L;

  /** The hard ceiling on forgiven floating kicks per player per hour. */
  public static final int HOURLY_CEILING = 3;

  static final long MAX_INCIDENT_MILLIS = 10_000L;
  static final int MAX_COOLDOWN_MINUTES = 24 * 60;

  /**
   * Floating kicks forgiven for players with enough playtime, as a per-player token bucket whose
   * size and hourly refill are the player's tier rate.
   *
   * @param tiers playtime thresholds in ascending order; below the first, nothing is forgiven
   * @param maxPerHour the cap no tier may exceed, itself at most {@value #HOURLY_CEILING}
   * @param incidentMillis how long one spent token keeps forgiving the same floating episode.
   *     Vanilla repeats the kick every tick until the client lands, so one token covers the repeats
   *     inside this window and no more.
   * @param movementFindingCooldownMinutes how long a Grim movement finding stops forgiveness and
   *     keeps the bucket empty
   * @param movementChecks Grim check names that count as movement findings, matched the way Grim's
   *     punishment groups match: case-insensitively, anywhere in the check name
   */
  public record TrustedFloating(
      List<Tier> tiers,
      int maxPerHour,
      long incidentMillis,
      int movementFindingCooldownMinutes,
      List<String> movementChecks) {

    public TrustedFloating {
      tiers = List.copyOf(tiers);
      movementChecks = List.copyOf(movementChecks);
      if (maxPerHour < 1 || maxPerHour > HOURLY_CEILING) {
        throw new IllegalArgumentException("maxPerHour must be 1.." + HOURLY_CEILING);
      }
      if (tiers.isEmpty()) {
        throw new IllegalArgumentException("trustedFloating.tiers must not be empty");
      }
      Tier previous = null;
      for (var tier : tiers) {
        if (tier.perHour() > maxPerHour) {
          throw new IllegalArgumentException(
              "tier perHour " + tier.perHour() + " exceeds maxPerHour " + maxPerHour);
        }
        if (previous != null
            && (tier.afterHours() <= previous.afterHours()
                || tier.perHour() <= previous.perHour())) {
          throw new IllegalArgumentException(
              "tiers must ascend in both afterHours and perHour: " + previous + " then " + tier);
        }
        previous = tier;
      }
      if (incidentMillis < 1L || incidentMillis > MAX_INCIDENT_MILLIS) {
        throw new IllegalArgumentException("incidentMillis must be 1.." + MAX_INCIDENT_MILLIS);
      }
      if (movementFindingCooldownMinutes < 1
          || movementFindingCooldownMinutes > MAX_COOLDOWN_MINUTES) {
        throw new IllegalArgumentException(
            "movementFindingCooldownMinutes must be 1.." + MAX_COOLDOWN_MINUTES);
      }
      if (movementChecks.isEmpty() || movementChecks.stream().anyMatch(String::isBlank)) {
        throw new IllegalArgumentException("movementChecks must list non-blank check names");
      }
    }

    /** Forgiven floating kicks per hour, which is also the bucket size, for this much playtime. */
    public int perHour(Duration playtime) {
      var rate = 0;
      for (var tier : tiers) {
        if (playtime.compareTo(Duration.ofHours(tier.afterHours())) >= 0) {
          rate = tier.perHour();
        }
      }
      return rate;
    }

    public Duration incident() {
      return Duration.ofMillis(incidentMillis);
    }

    public Duration movementFindingCooldown() {
      return Duration.ofMinutes(movementFindingCooldownMinutes);
    }

    /** Whether a Grim check with this name counts as a movement finding. */
    public boolean isMovementCheck(String checkName) {
      var name = checkName.toLowerCase(Locale.ROOT);
      return movementChecks.stream()
          .anyMatch(check -> name.contains(check.toLowerCase(Locale.ROOT)));
    }
  }

  /**
   * From {@code afterHours} of playtime on, {@code perHour} floating kicks are forgiven per hour.
   */
  public record Tier(int afterHours, int perHour) {
    public Tier {
      if (afterHours < 0) {
        throw new IllegalArgumentException("afterHours must not be negative");
      }
      if (perHour < 1) {
        throw new IllegalArgumentException("perHour must be at least 1");
      }
    }
  }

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
