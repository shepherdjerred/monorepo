package com.shepherdjerred.thestorm.landmarks.domain.step;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

final class StepRulesTest {
  private static final Instant NOW = Instant.parse("2026-11-07T12:00:00Z");

  @Test
  void lightningComesForWhoeverStandsStill() {
    var spots = List.of(new Spot(0, 0, 0), new Spot(5, 0, 0), new Spot(0, 16, 0));
    var random = new SplittableRandom(1);
    assertThat(Volley.choose(spots, List.of(new Spot(4, 0, 0)), 0, random))
        .containsExactly(new Spot(4, 0, 0));
    assertThat(Volley.choose(spots, List.of(new Spot(2.5, 0, 9)), 0, random)).isEmpty();
    // Floors without people are left alone.
    assertThat(Volley.choose(spots, List.of(new Spot(4, 0, 0)), 1, random))
        .containsExactlyInAnyOrder(new Spot(4, 0, 0), new Spot(5, 0, 0), new Spot(0, 0, 0));
    assertThat(Volley.choose(spots, List.of(), 1, random)).isEmpty();
  }

  @Test
  void aGaleHurtsButNeverKillsSomebodyWhoWasWell() {
    var wind = new StormBoss.Wind(0.3, 9.8, 4, 0.7);
    assertThat(wind.shock(4, 0, 20)).isEqualTo(4);
    // Standing at the edge from the first shock to the last, at any strength.
    for (var shock : List.of(4.0, 9.0, 100.0)) {
      assertThat(20 - gale(wind, shock, 20)).isCloseTo(6, within(1e-9));
      assertThat(40 - gale(wind, shock, 40)).isCloseTo(12, within(1e-9));
    }
    assertThatThrownBy(() -> new StormBoss.Wind(0.3, 9.8, 4, 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** The limit is for one gale. Who stays at the edge for the next one without healing dies. */
  @Test
  void aSecondGaleKillsSomebodyWhoLearnedNothing() {
    var wind = new StormBoss.Wind(0.3, 9.8, 4, 0.7);
    var left = 20 - gale(wind, 9, 20);
    assertThat(left - gale(wind, 9, 20)).isNegative();
  }

  /** What one whole gale takes from a player who stands at the edge: a shock each half second. */
  private static double gale(StormBoss.Wind wind, double shock, double full) {
    var taken = 0.0;
    for (var beat = 0; beat < 8; beat++) taken += wind.shock(shock, taken, full);
    return taken;
  }

  @Test
  void aRodShelters() {
    var rods = List.of(new Spot(0, 0, 0));
    assertThat(Volley.sheltered(new Spot(1, 1, 1), rods)).isTrue();
    assertThat(Volley.sheltered(new Spot(3, 0, 0), rods)).isFalse();
    assertThat(Volley.sheltered(new Spot(0, 16, 0), rods)).isFalse();
    assertThat(Volley.hits(new Spot(0, 0, 0), 1.7, new Spot(1, 1, 1))).isTrue();
    assertThat(Volley.hits(new Spot(0, 0, 0), 1.7, new Spot(1, 8, 1))).isFalse();
  }

  @ParameterizedTest
  @EnumSource
  void everyPatternLeavesRoomWithinFiveBlocks(Pattern pattern) {
    for (var turn = 0; turn < 8; turn++) {
      var safe = 0;
      var all = 0;
      for (var x = -11.0; x <= 11; x += 0.5) {
        for (var z = -11.0; z <= 11; z += 0.5) {
          if (Math.hypot(x, z) > 11) continue;
          all++;
          if (!pattern.strikes(x, z, turn)) safe++;
          assertThat(nearestSafe(pattern, turn, new Spot(x, 0, z)))
              .as("%s %s from %s %s", pattern, turn, x, z)
              .isLessThanOrEqualTo(5);
        }
      }
      assertThat((double) safe / all).isBetween(0.3, 0.7);
    }
  }

  private static double nearestSafe(Pattern pattern, int turn, Spot from) {
    var nearest = Double.MAX_VALUE;
    for (var x = -11.0; x <= 11; x += 0.5) {
      for (var z = -11.0; z <= 11; z += 0.5) {
        if (Math.hypot(x, z) > 11 || pattern.strikes(x, z, turn)) continue;
        nearest = Math.min(nearest, Math.hypot(x - from.x(), z - from.z()));
      }
    }
    return nearest;
  }

  @Test
  void onlyTheLeeOfAPostIsStill() {
    var wind = new Spot(0, 0, 0);
    var posts = List.of(new Spot(6, 0, 0));
    assertThat(Shelter.behind(wind, new Spot(8, 0, 0), posts)).isTrue();
    assertThat(Shelter.behind(wind, new Spot(4, 0, 0), posts)).isFalse();
    assertThat(Shelter.behind(wind, new Spot(8, 0, 4), posts)).isFalse();
    assertThat(Shelter.behind(wind, new Spot(-8, 0, 0), posts)).isFalse();
    assertThat(Shelter.behind(wind, new Spot(12, 0, 0), posts)).isFalse();
    assertThat(Shelter.behind(wind, wind, posts)).isFalse();
  }

  @Test
  void aWaveComesOnceTheLastOneIsBeaten() {
    var clock = new WaveClock(2, Duration.ofSeconds(5), NOW);
    assertThat(clock.look(0, NOW.plusSeconds(4))).isEqualTo(WaveClock.Cue.WAIT);
    assertThat(clock.look(0, NOW.plusSeconds(5))).isEqualTo(WaveClock.Cue.SEND);
    assertThat(clock.wave()).isZero();
    assertThat(clock.look(3, NOW.plusSeconds(60))).isEqualTo(WaveClock.Cue.WAIT);
    assertThat(clock.look(0, NOW.plusSeconds(61))).isEqualTo(WaveClock.Cue.WAIT);
    assertThat(clock.look(0, NOW.plusSeconds(65))).isEqualTo(WaveClock.Cue.SEND);
    assertThat(clock.look(1, NOW.plusSeconds(66))).isEqualTo(WaveClock.Cue.WAIT);
    assertThat(clock.look(0, NOW.plusSeconds(67))).isEqualTo(WaveClock.Cue.DONE);
  }

  @Test
  void axesBreakTwoPlates() {
    var bark = new Bark(3);
    assertThat(bark.hit(false)).isEqualTo(new Bark(2));
    assertThat(bark.hit(true).hit(true).gone()).isTrue();
  }

  @Test
  void theShieldComesBack() {
    var shield = new StormShield(new StormBoss.Shield(0.3, Duration.ofSeconds(10)));
    assertThat(shield.passes(NOW)).isEqualTo(0.3);
    shield.shatter(NOW);
    assertThat(shield.passes(NOW.plusSeconds(9))).isEqualTo(1);
    assertThat(shield.up(NOW.plusSeconds(10))).isTrue();
  }

  @Test
  void aBossWithMoreHealthThanTheServerAllowsFeelsLess() {
    assertThat(new Vitality(500).felt()).isEqualTo(1);
    var big = new Vitality(2048);
    assertThat(big.entity()).isEqualTo(1024);
    assertThat(big.felt()).isEqualTo(0.5);
  }
}
