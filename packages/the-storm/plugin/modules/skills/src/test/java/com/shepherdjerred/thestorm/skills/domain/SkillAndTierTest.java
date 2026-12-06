package com.shepherdjerred.thestorm.skills.domain;

import static java.util.stream.Collectors.counting;
import static java.util.stream.Collectors.groupingBy;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class SkillAndTierTest {

  @Test
  void twentySkillsAreBalancedAcrossFourCategories() {
    assertThat(Skill.values()).hasSize(20);
    assertThat(SkillCategory.values()).hasSize(4);

    Map<SkillCategory, Long> counts =
        Arrays.stream(Skill.values()).collect(groupingBy(Skill::category, counting()));
    assertThat(counts)
        .containsEntry(SkillCategory.GATHERING, 5L)
        .containsEntry(SkillCategory.COMBAT, 5L)
        .containsEntry(SkillCategory.CRAFT_UTILITY, 5L)
        .containsEntry(SkillCategory.ADVENTURE_ARCANE, 5L);

    for (var skill : Skill.values()) {
      assertThat(skill.id()).isEqualTo(skill.name().toLowerCase(Locale.ROOT));
      assertThat(skill.displayName()).isNotBlank();
      assertThat(skill.titleNoun()).isNotBlank();
      assertThat(skill.summary()).isNotBlank();
    }
    assertThat(Skill.MINING.titleNoun()).isEqualTo("Miner");
    assertThat(Skill.WOODCUTTING.titleNoun()).isEqualTo("Lumberjack");
    assertThat(Skill.REPAIR.titleNoun()).isEqualTo("Blacksmith");
    assertThat(Skill.SALVAGE.titleNoun()).isEqualTo("Scrapper");
    assertThat(Skill.COOKING.titleNoun()).isEqualTo("Chef");
    assertThat(Skill.EXPLORATION.titleNoun()).isEqualTo("Wayfarer");
    assertThat(Skill.SEAFARING.titleNoun()).isEqualTo("Navigator");
    assertThat(Skill.TRADING.titleNoun()).isEqualTo("Merchant");
  }

  @Test
  void skillTierMapsThresholdsAndNextChain() {
    assertThat(SkillTier.forLevel(0)).isEqualTo(SkillTier.NOVICE);
    assertThat(SkillTier.forLevel(49)).isEqualTo(SkillTier.NOVICE);
    assertThat(SkillTier.forLevel(50)).isEqualTo(SkillTier.INITIATE);
    assertThat(SkillTier.forLevel(99)).isEqualTo(SkillTier.INITIATE);
    assertThat(SkillTier.forLevel(100)).isEqualTo(SkillTier.APPRENTICE);
    assertThat(SkillTier.forLevel(249)).isEqualTo(SkillTier.APPRENTICE);
    assertThat(SkillTier.forLevel(250)).isEqualTo(SkillTier.JOURNEYMAN);
    assertThat(SkillTier.forLevel(499)).isEqualTo(SkillTier.JOURNEYMAN);
    assertThat(SkillTier.forLevel(500)).isEqualTo(SkillTier.EXPERT);
    assertThat(SkillTier.forLevel(749)).isEqualTo(SkillTier.EXPERT);
    assertThat(SkillTier.forLevel(750)).isEqualTo(SkillTier.MASTER);
    assertThat(SkillTier.forLevel(999)).isEqualTo(SkillTier.MASTER);
    assertThat(SkillTier.forLevel(1000)).isEqualTo(SkillTier.GRANDMASTER);

    assertThat(SkillTier.NOVICE.next()).contains(SkillTier.INITIATE);
    assertThat(SkillTier.MASTER.next()).contains(SkillTier.GRANDMASTER);
    assertThat(SkillTier.GRANDMASTER.next()).isEmpty();
    assertThat(SkillTier.GRANDMASTER.hexColor()).isEqualTo("#FFD700");

    assertThatThrownBy(() -> SkillTier.forLevel(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillTier.forLevel(1001)).isInstanceOf(IllegalArgumentException.class);
  }
}
