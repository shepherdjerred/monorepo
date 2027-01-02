package com.shepherdjerred.thestorm.landmarks.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class DifficultyTest {

  @Test
  void moreThanFourPlayersChangeNothing() {
    var crowd = new Crowd(0.3, 0.35, 0.75);
    assertThat(crowd.boss(1)).isEqualTo(1);
    assertThat(crowd.boss(4)).isEqualTo(3.25);
    assertThat(crowd.boss(9)).isEqualTo(3.25);
    assertThat(crowd.count(6, 1)).isEqualTo(6);
    assertThat(crowd.count(6, 4)).isEqualTo(12);
  }

  @Test
  void fourPlayersNeverFaceMoreThanFourTimesAsMuch() {
    assertThatThrownBy(() -> new Crowd(0.5, 0.5, 0.5)).hasMessageContaining("four players");
    assertThatThrownBy(() -> new Crowd(0, 0, 1.1)).hasMessageContaining("boss");
    var crowd = new Crowd(0.3, 0.35, 0.75);
    for (var alone = 1; alone <= 20; alone++) {
      assertThat(crowd.count(alone, 4) * crowd.health(4)).isLessThanOrEqualTo(4.0 * alone);
    }
  }

  @Test
  void strengthGrowsWithTheLevelUpToTheCap() {
    var strength = new Strength(100, 0.8, 0.6);
    assertThat(strength.health(0)).isEqualTo(1);
    assertThat(strength.health(50)).isCloseTo(1.4, within(1e-9));
    assertThat(strength.damage(250)).isCloseTo(1.6, within(1e-9));
  }

  @Test
  void strongerMobsDropMoreAndBetterBooks() {
    var drops =
        new BookDrops(0.1, 0.01, 0.5, List.of(new BookDrops.Tier(0, 1), new BookDrops.Tier(30, 3)));
    assertThat(drops.chance(0)).isEqualTo(0.1);
    assertThat(drops.chance(200)).isEqualTo(0.5);
    var random = new SplittableRandom(7);
    var seen = new int[6];
    for (var k = 0; k < 10_000; k++) {
      assertThat(drops.roll(10, random).orElse(1)).isEqualTo(1);
      drops.roll(40, random).ifPresent(tier -> seen[tier]++);
    }
    assertThat(seen[1]).isGreaterThan(seen[2]);
    assertThat(seen[2]).isGreaterThan(seen[3]);
    assertThat(seen[3]).isPositive();
    assertThat(seen[4]).isZero();
  }
}
