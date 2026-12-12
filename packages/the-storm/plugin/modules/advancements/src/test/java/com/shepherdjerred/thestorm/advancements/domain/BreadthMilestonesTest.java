package com.shepherdjerred.thestorm.advancements.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

final class BreadthMilestonesTest {
  @Test
  void breadthCountsSkillsAtEachThreshold() {
    assertThat(BreadthMilestones.skills(Map.of("a", 250, "b", 50, "c", 49))).isEmpty();
    assertThat(BreadthMilestones.skills(Map.of("a", 250, "b", 250, "c", 250, "d", 250, "e", 250)))
        .containsExactly("c_skills/breadth/50_5", "c_skills/breadth/250_5");
  }

  @Test
  void spellAndFocusThresholdsAreIndependent() {
    assertThat(BreadthMilestones.spells(20))
        .containsExactly("d_spells/variety/5", "d_spells/variety/20");
    assertThat(BreadthMilestones.foci(19)).containsExactly("d_spells/foci/5");
  }
}
