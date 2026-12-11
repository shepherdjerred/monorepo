package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.BeginnerXpBonus;
import com.shepherdjerred.thestorm.mobs.domain.config.BeginnerLuck;
import java.time.Duration;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class BeginnerCommandsTest {
  private static final BeginnerLuck LUCK =
      new BeginnerLuck(Duration.ofHours(6), Duration.ofHours(12), 0.1, 1, 64, 3, 8);
  private static final Optional<BeginnerXpBonus> XP = Optional.of(new BeginnerXpBonus(0.25, 50));

  static BeginnerStatus.Status at(boolean enabled, Duration active) {
    var millis = active.toMillis();
    return new BeginnerStatus.Status(
        enabled,
        active,
        LUCK.calmFor(),
        LUCK.normalAfter(),
        LUCK.damageMultiplier(millis),
        LUCK.progress(millis),
        LUCK.maxAggro(millis));
  }

  @Test
  void theCalmPhaseShowsFullProtection() {
    assertThat(BeginnerCommands.describe(at(true, Duration.ofMinutes(6)), XP))
        .isEqualTo(
            """
            Beginner's luck: calm, 11.9 active hours left.
            You take 10% of ordinary mob damage.
            At most 3 wilderness mobs can gather near you or fight you at once.
            Skills below level 50 earn +25% XP.
            You and survival NPCs cannot hurt each other until it ends.\
            """);
  }

  @Test
  void easingOffShowsTheCurrentDamageCapAndTaperedBonus() {
    assertThat(BeginnerCommands.describe(at(true, Duration.ofMinutes(630)), XP))
        .isEqualTo(
            """
            Beginner's luck: easing off, 1.5 active hours left.
            You take 86% of ordinary mob damage.
            At most 7 wilderness mobs can gather near you or fight you at once.
            Skills below level 50 earn +4% XP.
            You and survival NPCs cannot hurt each other until it ends.\
            """);
  }

  @Test
  void theXpLineIsLeftOutWithoutASkillsBonus() {
    var described = BeginnerCommands.describe(at(true, Duration.ZERO), Optional.empty());
    assertThat(described).doesNotContain("XP").contains("You take 10% of ordinary mob damage.");
    assertThat(
            BeginnerCommands.describe(
                at(true, Duration.ZERO), Optional.of(new BeginnerXpBonus(0, 50))))
        .isEqualTo(described);
  }

  @Test
  void endedAndDisabledAllowancesSaySo() {
    assertThat(BeginnerCommands.describe(at(true, Duration.ofHours(12)), XP))
        .isEqualTo("Beginner's luck has ended. Wilderness combat is at normal difficulty.");
    assertThat(BeginnerCommands.describe(at(false, Duration.ofHours(1)), XP))
        .isEqualTo("Beginner's luck is off.");
  }

  @Test
  void strengthIsFullWhileCalmAndTapersToNothing() {
    assertThat(at(true, Duration.ofHours(3)).strength()).isOne();
    assertThat(at(true, Duration.ofHours(9)).strength()).isEqualTo(0.5);
    assertThat(at(true, Duration.ofMinutes(719)).strength()).isPositive().isLessThan(0.001);
    assertThat(at(true, Duration.ofHours(12)).strength()).isZero();
    assertThat(at(false, Duration.ofHours(3)).strength()).isZero();
  }
}
