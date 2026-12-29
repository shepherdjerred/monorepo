package com.shepherdjerred.thestorm.essentials.domain.teleport;

import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;

/** Shared repeat-trip pricing, daily free {@code /spawn} and per-command cooldowns. */
public final class TeleportPricer {
  private final TeleportPricing pricing;

  public TeleportPricer(TeleportPricing pricing) {
    this.pricing = pricing;
  }

  public TeleportPricing pricing() {
    return pricing;
  }

  public Result<Quote, OnCooldown> quote(
      TeleportKind kind, TeleportUsage usage, Exemptions exemptions, Instant now) {
    var until = usage.until(kind);
    if (!exemptions.ignoresCooldown() && now.isBefore(until)) {
      return Result.err(new OnCooldown(kind, Duration.between(now, until)));
    }
    return Result.ok(preview(kind, usage, exemptions, now));
  }

  /** The current price with no cooldown check and no recorded use. */
  public Quote preview(TeleportKind kind, TeleportUsage usage, Exemptions exemptions, Instant now) {
    var base = pricing.prices().of(kind);
    var cooldown = exemptions.ignoresCooldown() ? Duration.ZERO : base.cooldown();
    if (exemptions.free() || base.cost() == 0) {
      return new Quote(kind, 0, cooldown, false);
    }
    if (kind == TeleportKind.SPAWN && hasDailyFreeSpawn(usage, now)) {
      return new Quote(kind, 0, cooldown, true);
    }
    var cost = base.cost() + pricing.ramp().surcharge(usage, now);
    return new Quote(kind, cost, cooldown, false);
  }

  /** Whether the player still has a daily free {@code /spawn} remaining at {@code now}. */
  public boolean hasDailyFreeSpawn(TeleportUsage usage, Instant now) {
    var allowance = pricing.freeSpawn();
    return allowance.perDay() > 0 && usage.freeSpawnsOn(allowance.dayOf(now)) < allowance.perDay();
  }

  /** Calendar day of {@code now} in the configured reset time zone. */
  public LocalDate freeSpawnDay(Instant now) {
    return pricing.freeSpawn().dayOf(now);
  }

  /** Time remaining from {@code now} until the next midnight in the configured reset time zone. */
  public Duration timeUntilNextFreeSpawn(Instant now) {
    return pricing.freeSpawn().timeUntilReset(now);
  }
}
