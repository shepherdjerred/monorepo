package com.shepherdjerred.thestorm.essentials.domain.teleport;

import java.time.Duration;
import java.time.Instant;
import java.util.Optional;

/** Adds a shared surcharge for consecutive paid trips until the player takes a break. */
public record TeleportRamp(Duration resetAfter, int crystalsPerTrip, int maximumSurcharge) {

  public TeleportRamp {
    if (resetAfter.isZero() || resetAfter.isNegative()) {
      throw new IllegalArgumentException("teleport price reset interval must be positive");
    }
    if (crystalsPerTrip <= 0 || maximumSurcharge < crystalsPerTrip) {
      throw new IllegalArgumentException(
          "teleport price step must be positive and fit under the cap");
    }
  }

  /** Older trips cannot raise the price beyond the cap. */
  public int historyLimit() {
    return Math.ceilDiv(maximumSurcharge, crystalsPerTrip);
  }

  public Optional<Instant> resetAt(TeleportUsage usage) {
    return usage.paidArrivals().stream().findFirst().map(arrival -> arrival.plus(resetAfter));
  }

  public long surcharge(TeleportUsage usage, Instant now) {
    var later = now;
    var trips = 0;
    for (var arrival : usage.paidArrivals()) {
      if (!later.isBefore(arrival.plus(resetAfter))) {
        break;
      }
      trips++;
      if (trips == historyLimit()) {
        return maximumSurcharge;
      }
      later = arrival;
    }
    return (long) trips * crystalsPerTrip;
  }
}
