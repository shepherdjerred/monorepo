package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

final class LevelUpAnnouncementsTest {

  @Test
  void announcesEveryTenthLevel() {
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 9, 10)).isTrue();
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 119, 120)).isTrue();
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 999, 1000)).isTrue();
  }

  @Test
  void announcesAJumpThatCrossesATenthLevel() {
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 118, 121)).isTrue();
  }

  @Test
  void staysQuietForOrdinaryLevels() {
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 11, 12)).isFalse();
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 121, 123)).isFalse();
    assertThat(LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 12, 12)).isFalse();
  }

  @Test
  void announcesEveryAbilityAndPerkUnlock() {
    for (var skill : Skill.values()) {
      for (var ability : AbilityRules.forSkill(skill)) {
        int unlock = ability.unlockLevel();
        assertThat(LevelUpAnnouncements.worthAnnouncing(skill, unlock - 1, unlock))
            .as("%s unlocks %s at %d", skill, ability.id(), unlock)
            .isTrue();
      }
      for (var perk : SkillPerkCatalog.forSkill(skill)) {
        int unlock = perk.unlockLevel();
        if (unlock > 0) {
          assertThat(LevelUpAnnouncements.worthAnnouncing(skill, unlock - 1, unlock))
              .as("%s unlocks %s at %d", skill, perk.meta().id(), unlock)
              .isTrue();
        }
      }
    }
  }

  @Test
  void announcesAnUnlockOffTheTenthLevel() {
    var offCycle =
        SkillPerkCatalog.all().stream()
            .filter(perk -> perk.unlockLevel() % LevelUpAnnouncements.MILESTONE_INTERVAL != 0)
            .findFirst();
    assertThat(offCycle).isPresent();
    var perk = offCycle.orElseThrow();
    int unlock = perk.unlockLevel();
    assertThat(LevelUpAnnouncements.worthAnnouncing(perk.skill(), unlock - 1, unlock)).isTrue();
  }

  @Test
  void rejectsLevelsOutsideTheScale() {
    assertThatThrownBy(() -> LevelUpAnnouncements.worthAnnouncing(Skill.MINING, -1, 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> LevelUpAnnouncements.worthAnnouncing(Skill.MINING, 999, 1001))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
