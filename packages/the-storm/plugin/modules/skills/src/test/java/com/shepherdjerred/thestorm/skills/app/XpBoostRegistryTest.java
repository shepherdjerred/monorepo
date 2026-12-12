package com.shepherdjerred.thestorm.skills.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;
import org.junit.jupiter.api.Test;

final class XpBoostRegistryTest {

  private static final XpBoosts.Award MINING = new XpBoosts.Award(new UUID(0, 1), "mining");

  @Test
  void appliesMatchingBoostsInNameOrder() {
    var boosts = new XpBoostRegistry();
    boosts.register("zeta", 1.25, award -> true);
    boosts.register("alpha", 2.0, award -> award.skillId().equals("mining"));
    boosts.register("fishing-only", 3.0, award -> award.skillId().equals("fishing"));

    assertThat(boosts.applying(MINING))
        .containsExactly(java.util.Map.entry("alpha", 2.0), java.util.Map.entry("zeta", 1.25));
  }

  @Test
  void rejectsBadNamesFactorsAndDuplicates() {
    var boosts = new XpBoostRegistry();
    boosts.register("winter-vigil", 1.5, award -> true);

    assertThatThrownBy(() -> boosts.register("winter-vigil", 2.0, award -> true))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("already registered");
    assertThatThrownBy(() -> boosts.register("Winter Vigil", 2.0, award -> true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> boosts.register("zero", 0.0, award -> true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> boosts.register("huge", XpBoosts.MAX_FACTOR + 1, award -> true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> boosts.register("nan", Double.NaN, award -> true))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void unregisterRemovesOnlyThatBoost() {
    var boosts = new XpBoostRegistry();
    boosts.register("a", 2.0, award -> true);
    boosts.register("b", 3.0, award -> true);
    boosts.unregister("a");
    boosts.unregister("never-registered");

    assertThat(boosts.applying(MINING)).containsOnlyKeys("b");
    boosts.register("a", 1.1, award -> true);
    assertThat(boosts.applying(MINING)).containsOnlyKeys("a", "b");
  }
}
