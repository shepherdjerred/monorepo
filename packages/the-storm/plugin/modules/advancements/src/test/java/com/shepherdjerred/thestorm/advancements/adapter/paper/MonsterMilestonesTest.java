package com.shepherdjerred.thestorm.advancements.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class MonsterMilestonesTest {
  @Test
  void thresholdsRequireFairKillsAndIncludeEarlierMilestones() {
    assertThat(MonsterMilestones.paths(9, 9)).isEmpty();
    assertThat(MonsterMilestones.paths(10, 25))
        .containsExactly(
            "a_survival/monsters/kills_10",
            "a_survival/monsters/level_10",
            "a_survival/monsters/level_25");
    assertThat(MonsterMilestones.paths(100, 50))
        .containsExactly(
            "a_survival/monsters/kills_10",
            "a_survival/monsters/kills_100",
            "a_survival/monsters/level_10",
            "a_survival/monsters/level_25",
            "a_survival/monsters/level_50");
  }
}
