package com.shepherdjerred.thestorm.landmarks.domain.step;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class BossRulesTest {
  private static final Body BODY = new Body(20, 4, 0.25, 1);
  private static final Map<String, MobSpec> MOBS =
      Map.of("footman", new MobSpec("ZOMBIE", "AIR", BODY, new Trait.Plain()));
  private static final Ground GROUND = new Ground("throne", 11, 9, 2);

  @Test
  void theLastWakeRepeats() {
    var guards = new Guards(MOBS, List.of(Map.of("footman", 2), Map.of("footman", 5)));
    assertThat(guards.wake(0)).containsEntry("footman", 2);
    assertThat(guards.wake(1)).containsEntry("footman", 5);
    assertThat(guards.wake(7)).containsEntry("footman", 5);
  }

  @Test
  void guardsThatNobodyDescribedAreRefused() {
    assertThatThrownBy(() -> new Guards(MOBS, List.of(Map.of("ghost", 1))))
        .hasMessageContaining("ghost");
    assertThatThrownBy(() -> new Guards(MOBS, List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aBossNeedsTheSpotsOfItsMoves() {
    var guards = new Guards(MOBS, List.of(Map.of("footman", 1)));
    var boss =
        new Boss(
            "castellan",
            GROUND,
            new Boss.Foe("castellan", "VINDICATOR", "AIR", BODY),
            List.of(
                new Boss.Call(Duration.ofSeconds(30), "add", true, guards),
                new Boss.Shove(Duration.ofSeconds(20), Duration.ofSeconds(1), 6, 1)));
    assertThat(boss.spots()).containsExactlyInAnyOrder("throne", "add");
  }

  @Test
  void aRingIsStruckBeforeTheNextIsShown() {
    var second = Duration.ofSeconds(1);
    assertThatThrownBy(() -> new Boss.Rings(second, second, 3, new Blow(4, 2)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** From full health, without armour, a player is still alive after the cold. */
  @Test
  void theColdLeavesAHealthyPlayerAlive() {
    var ember = new Near("ember", 3);
    var every = Duration.ofSeconds(20);
    var warning = Duration.ofSeconds(3);
    assertThat(new Boss.Freeze(every, warning, 0.6, ember).spots()).containsExactly("ember");
    assertThatThrownBy(() -> new Boss.Freeze(every, warning, 1, ember))
        .hasMessageContaining("alive");
    assertThatThrownBy(() -> new Boss.Freeze(warning, warning, 0.6, ember))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void hallsNeedGuardsAndGates() {
    var guards = new Guards(MOBS, List.of(Map.of("footman", 1)));
    assertThat(new Halls("halls", new Reach(11, 7, 1.5), guards).spots())
        .containsExactlyInAnyOrder("hall", "guard", "gate");
  }
}
