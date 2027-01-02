package com.shepherdjerred.thestorm.skygear.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The hook's pull, rising air, flight limits, Skyglass amounts and recharges. */
final class MovementRulesTest {

  private static final GearConfig.Pull PULL =
      new GearConfig.Pull(1.1, 1.2, Duration.ofSeconds(4), Duration.ofSeconds(10));
  private static final FlightLimits FLIGHT = new FlightLimits(8, 0.25, Duration.ofSeconds(5));
  private static final GearConfig.Glass GLASS =
      new GearConfig.Glass("minecraft:light_blue_stained_glass", 1, 3, 1);

  @ParameterizedTest
  @ValueSource(ints = {2, 16, 28, 48})
  void aHookReachesEveryBlockInItsRange(int distance) {
    var target = new Vec(distance * 0.6, distance * 0.8, 0);
    var ride = new HookRide(target, PULL);
    var at = new Vec(0, 0, 0);

    for (var tick = 0; tick < 80; tick++) {
      switch (ride.next(at, false)) {
        case HookRide.Step.Pull(var velocity) -> {
          assertThat(velocity.length()).isLessThanOrEqualTo(PULL.speed() + 1e-9);
          at = new Vec(at.x() + velocity.x(), at.y() + velocity.y(), at.z() + velocity.z());
        }
        case HookRide.Step.Arrive ignored -> {
          assertThat(target.minus(at).length()).isLessThanOrEqualTo(PULL.arrive());
          return;
        }
        case HookRide.Step.LetGo ignored -> throw new AssertionError("let go at " + at);
      }
    }
    throw new AssertionError("never arrived: " + at);
  }

  @Test
  void sneakingLetsGo() {
    assertThat(new HookRide(new Vec(20, 0, 0), PULL).next(new Vec(0, 0, 0), true))
        .isEqualTo(new HookRide.Step.LetGo());
  }

  @Test
  void aHookLetsGoOfSomeoneStuckBehindAWall() {
    var ride = new HookRide(new Vec(20, 0, 0), PULL);
    HookRide.Step step = new HookRide.Step.Arrive(new Vec(0, 0, 0));
    for (var tick = 0; tick <= HookRide.STUCK_TICKS + 1; tick++) {
      step = ride.next(new Vec(0, 0, 0), false);
    }

    assertThat(step).isEqualTo(new HookRide.Step.LetGo());
  }

  @Test
  void risingAirLiftsInsideTheColumnOnlyAndHoldsAtTheTop() {
    var column = new Column(new Vec(0, 64, 0), 24, 1.5);

    assertThat(column.on(new Vec(1, 64, 1))).isEqualTo(Column.Effect.RISE);
    assertThat(column.on(new Vec(0, 85, 0))).isEqualTo(Column.Effect.RISE);
    assertThat(column.on(new Vec(0, 86.5, 0))).isEqualTo(Column.Effect.HOLD);
    assertThat(column.on(new Vec(0, 91, 0))).isEqualTo(Column.Effect.NONE);
    assertThat(column.on(new Vec(1.6, 70, 0))).isEqualTo(Column.Effect.NONE);
    assertThat(column.on(new Vec(0, 62, 0))).isEqualTo(Column.Effect.NONE);
  }

  @Test
  void elytraWearEightTimesAsFastAfterUnbreaking() {
    assertThat(FLIGHT.wear(1, 400)).isEqualTo(8);
    assertThat(FLIGHT.wear(0, 400)).isZero();
  }

  @Test
  void wornOutElytraKeepTheirLastPointInsteadOfBreaking() {
    assertThat(FLIGHT.wear(1, 5)).isEqualTo(4);
    assertThat(FLIGHT.wear(1, 2)).isEqualTo(1);
    assertThat(FLIGHT.wear(1, 1)).isEqualTo(1);
  }

  @Test
  void aBoostLastsAQuarterAsLong() {
    assertThat(FLIGHT.boost(40)).isEqualTo(10);
    assertThat(FLIGHT.boost(1)).isEqualTo(1);
  }

  @Test
  void generatedGlassGivesOneToThreeAndFortuneAddsUpToItsLevel() {
    var random = new Random(7);
    var plain = random.ints(500).map(i -> broken(0, random)).summaryStatistics();
    var lucky = random.ints(2000).map(i -> broken(3, random)).summaryStatistics();

    assertThat(List.of(plain.getMin(), plain.getMax())).containsExactly(1, 3);
    assertThat(List.of(lucky.getMin(), lucky.getMax())).containsExactly(1, 6);
  }

  private static int broken(int fortune, Random random) {
    return new GlassBreak(false, true, false, fortune).skyglass(GLASS, random);
  }

  @Test
  void placedGlassSilkTouchAndBareHandsGiveNothing() {
    var random = new Random(7);

    assertThat(new GlassBreak(true, true, false, 3).skyglass(GLASS, random)).isZero();
    assertThat(new GlassBreak(false, true, true, 0).skyglass(GLASS, random)).isZero();
    assertThat(new GlassBreak(false, false, false, 0).skyglass(GLASS, random)).isZero();
  }

  @Test
  void strongerMobsDropSkyglassMoreOftenUpToALimit() {
    var drops = new MobDrops(0.02, 0.002, 0.2);

    assertThat(drops.chance(0)).isCloseTo(0.02, within(1e-9));
    assertThat(drops.chance(50)).isCloseTo(0.12, within(1e-9));
    assertThat(drops.chance(100)).isCloseTo(0.2, within(1e-9));
  }

  @Test
  void aCooldownEndsExactlyOnTime() {
    var cooldowns = new Cooldowns();
    var player = new UUID(0, 1);
    var now = Instant.parse("2027-01-01T12:00:00Z");
    cooldowns.start(player, now.plusSeconds(8));

    assertThat(cooldowns.left(player, now)).isEqualTo(Duration.ofSeconds(8));
    assertThat(cooldowns.left(player, now.plusSeconds(8))).isZero();
    assertThat(cooldowns.left(new UUID(0, 2), now)).isZero();
  }

  @Test
  void footingKeepsTheNewestPlaceFirstAndForgetsOtherWorlds() {
    var footing = new Footing();
    for (var x = 0; x <= 100; x++) {
      footing.stood("skylands", new Cell(x, 64, 0));
    }

    assertThat(footing.in("skylands"))
        .hasSize(Footing.KEPT)
        .first()
        .isEqualTo(new Cell(100, 64, 0));
    assertThat(footing.in("skylands").get(2).x()).isLessThanOrEqualTo(96);
    assertThat(footing.in("world")).isEmpty();
    footing.stood("world", new Cell(1, 70, 1));
    assertThat(footing.in("world")).containsExactly(new Cell(1, 70, 1));
    assertThat(footing.in("skylands")).isEmpty();
  }
}
