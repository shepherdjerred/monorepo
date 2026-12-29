package com.shepherdjerred.thestorm.essentials.domain.teleport;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class TeleportPricerTest {
  static final Instant T0 = Instant.parse("2026-09-25T12:00:00Z");

  static TeleportPricing pricing() {
    return pricing(new DailyFreeSpawn(1, "America/Los_Angeles"));
  }

  static TeleportPricing pricing(DailyFreeSpawn freeSpawn) {
    var normal = new TeleportPrice(25, Duration.ofMinutes(1));
    return new TeleportPricing(
        new TeleportPrices(
            new TeleportPrice(10, Duration.ofSeconds(30)),
            normal,
            new TeleportPrice(25, Duration.ofMinutes(1)),
            normal,
            new TeleportPrice(15, Duration.ofSeconds(30)),
            normal),
        Duration.ofDays(7),
        freeSpawn,
        new TeleportRamp(Duration.ofMinutes(20), 10, 50));
  }

  static Quote quote(TeleportKind kind, TeleportUsage usage, Exemptions exemptions) {
    return new TeleportPricer(pricing())
        .quote(kind, usage, exemptions, T0)
        .fold(
            quoted -> quoted,
            error -> {
              throw new AssertionError(error);
            });
  }

  static Quote quoteAt(
      TeleportPricing pricing, TeleportKind kind, TeleportUsage usage, Instant at) {
    return new TeleportPricer(pricing)
        .quote(kind, usage, Exemptions.NONE, at)
        .fold(
            quoted -> quoted,
            error -> {
              throw new AssertionError(error);
            });
  }

  @Test
  void aFreshPlayerPaysTheBasePrice() {
    var quoted = quote(TeleportKind.HOME, TeleportUsage.EMPTY, Exemptions.NONE);
    assertThat(quoted.cost()).isEqualTo(25);
    assertThat(quoted.cooldown()).isEqualTo(Duration.ofMinutes(1));
    assertThat(quoted.dailyFreeSpawn()).isFalse();
  }

  @Test
  void oneKindDoesNotBlockAnother() {
    var usage = TeleportUsage.EMPTY.with(TeleportKind.HOME, T0.plusSeconds(60));
    var warp = quote(TeleportKind.WARP, usage, Exemptions.NONE);
    assertThat(warp.cost()).isEqualTo(15);
    assertThat(new TeleportPricer(pricing()).quote(TeleportKind.HOME, usage, Exemptions.NONE, T0))
        .isEqualTo(Result.err(new OnCooldown(TeleportKind.HOME, Duration.ofSeconds(60))));
  }

  @Test
  void aFreeExemptionZerosTheCostAndKeepsTheCooldown() {
    var recent = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(60)));
    var quoted = quote(TeleportKind.RTP, recent, new Exemptions(true, false));
    assertThat(quoted.cost()).isZero();
    assertThat(quoted.cooldown()).isEqualTo(Duration.ofMinutes(1));
    assertThat(quoted.dailyFreeSpawn()).isFalse();

    var exemptSpawn = quote(TeleportKind.SPAWN, TeleportUsage.EMPTY, new Exemptions(true, false));
    assertThat(exemptSpawn.cost()).isZero();
    assertThat(exemptSpawn.dailyFreeSpawn()).isFalse();
  }

  @Test
  void repeatPriceCountsConsecutiveArrivalsAcrossCommandsAndIsCapped() {
    var recent = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(600), T0.minusSeconds(1680)));
    assertThat(quote(TeleportKind.WARP, recent, Exemptions.NONE).cost()).isEqualTo(35);

    var day = pricing().freeSpawn().dayOf(T0);
    var capped = new TeleportUsage(Map.of(), List.of(T0, T0, T0, T0, T0, T0)).withFreeSpawnOn(day);
    assertThat(quote(TeleportKind.SPAWN, capped, Exemptions.NONE).cost()).isEqualTo(60);
  }

  @Test
  void thePriceResetsExactlyTwentyMinutesAfterTheLastPaidArrival() {
    var recent = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(1199)));
    assertThat(quote(TeleportKind.BACK, recent, Exemptions.NONE).cost()).isEqualTo(35);
    var expired = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(1200)));
    assertThat(quote(TeleportKind.BACK, expired, Exemptions.NONE).cost()).isEqualTo(25);
    assertThat(pricing().ramp().resetAt(expired)).contains(T0);
  }

  @Test
  void aTripBeforeAnEarlierBreakDoesNotCount() {
    var recent = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(60), T0.minusSeconds(1260)));
    assertThat(quote(TeleportKind.HOME, recent, Exemptions.NONE).cost()).isEqualTo(35);
  }

  @Test
  void ignoringCooldownZerosIt() {
    var usage = TeleportUsage.EMPTY.with(TeleportKind.HOME, T0.plusSeconds(60));
    var quoted = quote(TeleportKind.HOME, usage, new Exemptions(false, true));
    assertThat(quoted.cost()).isEqualTo(25);
    assertThat(quoted.cooldown()).isZero();
  }

  @Test
  void theCooldownEndsExactlyAtTheInstant() {
    var usage = TeleportUsage.EMPTY.with(TeleportKind.HOME, T0);
    var quoted = quote(TeleportKind.HOME, usage, Exemptions.NONE);
    assertThat(quoted.cost()).isEqualTo(25);
  }

  @Test
  void firstSpawnOfThePacificDayIsFreeWithCooldownAndSecondChargesBasePrice() {
    var pricer = new TeleportPricer(pricing());
    var withRamp = new TeleportUsage(Map.of(), List.of(T0.minusSeconds(60)));

    var first = quote(TeleportKind.SPAWN, withRamp, Exemptions.NONE);
    assertThat(first.cost()).isZero();
    assertThat(first.cooldown()).isEqualTo(Duration.ofSeconds(30));
    assertThat(first.dailyFreeSpawn()).isTrue();
    assertThat(pricer.hasDailyFreeSpawn(TeleportUsage.EMPTY, T0)).isTrue();

    var usedToday = TeleportUsage.EMPTY.withFreeSpawnOn(pricer.freeSpawnDay(T0));
    assertThat(pricer.hasDailyFreeSpawn(usedToday, T0)).isFalse();
    var second = quote(TeleportKind.SPAWN, usedToday, Exemptions.NONE);
    assertThat(second.cost()).isEqualTo(10);
    assertThat(second.cooldown()).isEqualTo(Duration.ofSeconds(30));
    assertThat(second.dailyFreeSpawn()).isFalse();

    var coolingDown = TeleportUsage.EMPTY.with(TeleportKind.SPAWN, T0.plusSeconds(15));
    assertThat(pricer.quote(TeleportKind.SPAWN, coolingDown, Exemptions.NONE, T0))
        .isEqualTo(Result.err(new OnCooldown(TeleportKind.SPAWN, Duration.ofSeconds(15))));
  }

  @Test
  void dailyFreeSpawnResetsAtPacificMidnightAcrossPdtAndPst() {
    var rules = pricing();
    var pricer = new TeleportPricer(rules);

    // PDT (UTC-7): 2026-09-25T06:59:59Z is 2026-09-24 23:59:59 PDT.
    var beforePdtMidnight = Instant.parse("2026-09-25T06:59:59Z");
    var atPdtMidnight = Instant.parse("2026-09-25T07:00:00Z");
    var usedPdt = TeleportUsage.EMPTY.withFreeSpawnOn(pricer.freeSpawnDay(beforePdtMidnight));
    assertThat(pricer.timeUntilNextFreeSpawn(beforePdtMidnight)).isEqualTo(Duration.ofSeconds(1));
    assertThat(quoteAt(rules, TeleportKind.SPAWN, usedPdt, beforePdtMidnight).cost()).isEqualTo(10);
    var afterPdt = quoteAt(rules, TeleportKind.SPAWN, usedPdt, atPdtMidnight);
    assertThat(afterPdt.cost()).isZero();
    assertThat(afterPdt.dailyFreeSpawn()).isTrue();

    // PST (UTC-8): 2026-01-15T07:59:59Z is 2026-01-14 23:59:59 PST.
    var beforePstMidnight = Instant.parse("2026-01-15T07:59:59Z");
    var atPstMidnight = Instant.parse("2026-01-15T08:00:00Z");
    var usedPst = TeleportUsage.EMPTY.withFreeSpawnOn(pricer.freeSpawnDay(beforePstMidnight));
    assertThat(pricer.timeUntilNextFreeSpawn(beforePstMidnight)).isEqualTo(Duration.ofSeconds(1));
    assertThat(quoteAt(rules, TeleportKind.SPAWN, usedPst, beforePstMidnight).cost()).isEqualTo(10);
    var afterPst = quoteAt(rules, TeleportKind.SPAWN, usedPst, atPstMidnight);
    assertThat(afterPst.cost()).isZero();
    assertThat(afterPst.dailyFreeSpawn()).isTrue();

    // DST transition days: spring forward is 23h, fall back is 25h.
    assertThat(pricer.timeUntilNextFreeSpawn(Instant.parse("2026-03-08T08:00:00Z")))
        .isEqualTo(Duration.ofHours(23));
    assertThat(pricer.timeUntilNextFreeSpawn(Instant.parse("2026-11-01T07:00:00Z")))
        .isEqualTo(Duration.ofHours(25));
  }

  @Test
  void zeroDailyAllowanceDisablesFreeSpawn() {
    var rules = pricing(DailyFreeSpawn.NONE);
    var quoted = quoteAt(rules, TeleportKind.SPAWN, TeleportUsage.EMPTY, T0);
    assertThat(quoted.cost()).isEqualTo(10);
    assertThat(quoted.dailyFreeSpawn()).isFalse();
  }
}
