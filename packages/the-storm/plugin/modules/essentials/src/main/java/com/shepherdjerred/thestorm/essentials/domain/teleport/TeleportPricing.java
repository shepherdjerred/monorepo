package com.shepherdjerred.thestorm.essentials.domain.teleport;

import java.time.Duration;

/** Base price and cooldown by command, with a shared surcharge for repeat trips. */
public record TeleportPricing(TeleportPrices prices, Duration rtpFreeFor, TeleportRamp ramp) {

  public TeleportPricing {
    if (rtpFreeFor.isNegative()) {
      throw new IllegalArgumentException("RTP free period must not be negative: " + rtpFreeFor);
    }
    for (var kind : TeleportKind.values()) {
      if (prices.of(kind).cost() > Long.MAX_VALUE - ramp.maximumSurcharge()) {
        throw new IllegalArgumentException("maximum teleport cost is too high for " + kind.id());
      }
    }
  }
}
