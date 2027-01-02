package com.shepherdjerred.thestorm.arena.domain.boss;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.arena.domain.wave.AbilitySpec;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilityType;
import java.time.Duration;
import java.util.Optional;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

final class BossRulesTest {

  private static AbilitySpec every(AbilityType type, int seconds) {
    return switch (type) {
      case HEART ->
          new AbilitySpec(type, Duration.ofSeconds(seconds), 0, 0.25, 4, Optional.empty());
      case SUMMON_ADDS ->
          new AbilitySpec(type, Duration.ofSeconds(seconds), 0, 0, 1, Optional.of("z"));
      case CHAIN_LIGHTNING ->
          new AbilitySpec(type, Duration.ofSeconds(seconds), 5, 2, 2, Optional.empty());
      default -> new AbilitySpec(type, Duration.ofSeconds(seconds), 5, 2, 0, Optional.empty());
    };
  }

  @Test
  void theHeartBreaksAfterItsHits() {
    var heart = HeartState.of(every(AbilityType.HEART, 25));

    var first = heart.hit();
    assertThat(first).isInstanceOf(HeartState.Hit.Cracked.class);
    assertThat(((HeartState.Hit.Cracked) first).remaining()).isEqualTo(3);
    var second = first.heart().hit().heart().hit();
    assertThat(second).isInstanceOf(HeartState.Hit.Cracked.class);

    var broken = second.heart().hit();
    assertThat(broken).isEqualTo(new HeartState.Hit.Broken(0.25, new HeartState(4, 0, 0.25)));
  }

  @Test
  void aOneHitHeartBreaksAtOnce() {
    assertThat(new HeartState(1, 0, 0.5).hit()).isInstanceOf(HeartState.Hit.Broken.class);
  }

  @Test
  void onlyAHeartAbilityMakesAHeart() {
    assertThatThrownBy(() -> HeartState.of(every(AbilityType.DISORIENT, 5)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new HeartState(2, 2, 0.5))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new HeartState(2, 0, 0)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void theHeartAlwaysMovesToAnotherSpawn() {
    var random = RandomGenerator.of("L64X128MixRandom");
    for (var i = 0; i < 200; i++) {
      var current = i % 4;
      var next = HeartState.relocate(current, 4, random);
      assertThat(next).isBetween(0, 3).isNotEqualTo(current);
    }
    assertThat(HeartState.relocate(0, 1, random)).isZero();
    assertThatThrownBy(() -> HeartState.relocate(4, 4, random))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
