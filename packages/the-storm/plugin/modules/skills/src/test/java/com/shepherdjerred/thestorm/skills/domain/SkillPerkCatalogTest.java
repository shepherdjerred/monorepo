package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashSet;
import org.junit.jupiter.api.Test;

final class SkillPerkCatalogTest {

  @Test
  void everySkillHasConstantsAndThreeSpecsPerTier() {
    var seenIds = new HashSet<String>();
    for (var skill : Skill.values()) {
      var constants = SkillPerkCatalog.constantFor(skill);
      var spec1 = SkillPerkCatalog.specializationsFor(skill, PerkKind.SPECIALIZATION_1);
      var spec2 = SkillPerkCatalog.specializationsFor(skill, PerkKind.SPECIALIZATION_2);

      assertThat(constants).as("constant passives for %s", skill).hasSizeGreaterThanOrEqualTo(2);
      assertThat(spec1).as("spec1 choices for %s", skill).hasSize(3);
      assertThat(spec2).as("spec2 choices for %s", skill).hasSize(3);

      for (var perk : SkillPerkCatalog.forSkill(skill)) {
        assertThat(perk.skill()).isEqualTo(skill);
        assertThat(perk.unlockLevel()).isBetween(0, Experience.MAX_LEVEL);
        assertThat(seenIds.add(perk.id())).as("unique perk id %s", perk.id()).isTrue();
        assertThat(SkillPerkCatalog.byId(perk.id())).contains(perk);
        assertThat(SkillPerkCatalog.formattedBonus(perk.id(), 0)).isNotBlank();
        assertThat(SkillPerkCatalog.formattedBonus(perk.id(), 500)).isNotBlank();
        assertThat(SkillPerkCatalog.formattedBonus(perk.id(), 1000)).isNotBlank();
      }
      assertThat(spec1).allSatisfy(p -> assertThat(p.unlockLevel()).isEqualTo(150));
      assertThat(spec2).allSatisfy(p -> assertThat(p.unlockLevel()).isEqualTo(500));
    }
    assertThat(SkillPerkCatalog.all()).hasSize(seenIds.size());
  }

  @Test
  void isPerkActiveRespectsUnlockLevelSkillAndMutualExclusion() {
    var miningConstants = SkillPerkCatalog.constantFor(Skill.MINING);
    var firstConstant = miningConstants.getFirst();
    var spec1 = SkillPerkCatalog.specializationsFor(Skill.MINING, PerkKind.SPECIALIZATION_1);
    var spec2 = SkillPerkCatalog.specializationsFor(Skill.MINING, PerkKind.SPECIALIZATION_2);

    var empty = SkillLoadout.empty();
    assertThat(
            SkillPerkCatalog.isPerkActive(
                Skill.MINING, firstConstant.id(), firstConstant.unlockLevel() - 1, empty))
        .isFalse();
    assertThat(
            SkillPerkCatalog.isPerkActive(
                Skill.MINING, firstConstant.id(), firstConstant.unlockLevel(), empty))
        .isTrue();
    assertThat(SkillPerkCatalog.isPerkActive(Skill.SWORDS, firstConstant.id(), 1000, empty))
        .isFalse();

    var chosen1 = spec1.get(0).id();
    var other1 = spec1.get(1).id();
    var chosen2 = spec2.get(2).id();
    var other2 = spec2.get(0).id();
    var loadout = new SkillLoadout(null, chosen1, chosen2);

    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, chosen1, 149, loadout)).isFalse();
    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, chosen1, 150, loadout)).isTrue();
    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, other1, 500, loadout)).isFalse();

    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, chosen2, 499, loadout)).isFalse();
    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, chosen2, 500, loadout)).isTrue();
    assertThat(SkillPerkCatalog.isPerkActive(Skill.MINING, other2, 1000, loadout)).isFalse();
  }

  @Test
  void rejectsUnknownPerkIdAndInvalidKind() {
    assertThat(SkillPerkCatalog.byId("nonexistent_perk")).isEmpty();
    assertThat(
            SkillPerkCatalog.isPerkActive(
                Skill.MINING, "nonexistent_perk", 500, SkillLoadout.empty()))
        .isFalse();
    assertThatThrownBy(() -> SkillPerkCatalog.specializationsFor(Skill.MINING, PerkKind.CONSTANT))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillPerkCatalog.formattedBonus("nonexistent_perk", 100))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillPerkCatalog.formattedBonus("mining_double_drops", -1))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
