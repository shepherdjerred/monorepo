package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashSet;
import org.junit.jupiter.api.Test;

final class AbilityRulesTest {

  @Test
  void everySkillHasAtLeastTwoUniqueActiveAbilities() {
    var seenIds = new HashSet<String>();
    for (var skill : Skill.values()) {
      var abilities = AbilityRules.forSkill(skill);
      assertThat(abilities).as("active abilities for %s", skill).hasSizeGreaterThanOrEqualTo(2);
      assertThat(abilities.getFirst().unlockLevel()).isEqualTo(AbilityRules.TIER_1_UNLOCK);
      assertThat(AbilityRules.defaultFor(skill)).isEqualTo(abilities.getFirst());

      int previousUnlock = -1;
      for (var ability : abilities) {
        assertThat(ability.skill()).isEqualTo(skill);
        assertThat(ability.unlockLevel()).isGreaterThan(previousUnlock);
        previousUnlock = ability.unlockLevel();
        assertThat(seenIds.add(ability.id())).as("unique ability id %s", ability.id()).isTrue();
        assertThat(AbilityRules.byId(ability.id())).contains(ability);
      }
    }
    assertThat(AbilityRules.all()).hasSize(seenIds.size());
  }

  @Test
  void durationAndCooldownScaleMonotonicallyAcrossCurve() {
    assertThat(AbilityRules.durationSeconds(0)).isEqualTo(AbilityRules.MIN_DURATION_SECONDS);
    assertThat(AbilityRules.durationSeconds(1000)).isEqualTo(AbilityRules.MAX_DURATION_SECONDS);
    assertThat(AbilityRules.cooldownSeconds(0)).isEqualTo(AbilityRules.MAX_COOLDOWN_SECONDS);
    assertThat(AbilityRules.cooldownSeconds(1000)).isEqualTo(AbilityRules.MIN_COOLDOWN_SECONDS);

    int prevDuration = AbilityRules.durationSeconds(0);
    int prevCooldown = AbilityRules.cooldownSeconds(0);
    for (int level = 1; level <= Experience.MAX_LEVEL; level++) {
      int duration = AbilityRules.durationSeconds(level);
      int cooldown = AbilityRules.cooldownSeconds(level);
      assertThat(duration).isGreaterThanOrEqualTo(prevDuration);
      assertThat(cooldown).isLessThanOrEqualTo(prevCooldown);
      prevDuration = duration;
      prevCooldown = cooldown;
    }
  }

  @Test
  void effectiveActiveAppliesOverrideAndFallbackRules() {
    var empty = SkillLoadout.empty();
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 49, empty)).isEmpty();
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 50, empty))
        .map(ActiveAbility::id)
        .contains("super_breaker");

    var tier2Equipped = new SkillLoadout("vein_pulse", null, null);
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 100, tier2Equipped))
        .map(ActiveAbility::id)
        .contains("super_breaker");
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 250, tier2Equipped))
        .map(ActiveAbility::id)
        .contains("vein_pulse");

    var wrongSkillEquipped = new SkillLoadout("tree_feller", null, null);
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 500, wrongSkillEquipped))
        .map(ActiveAbility::id)
        .contains("super_breaker");

    var unknownEquipped = new SkillLoadout("nonexistent_active", null, null);
    assertThat(AbilityRules.effectiveActive(Skill.MINING, 500, unknownEquipped))
        .map(ActiveAbility::id)
        .contains("super_breaker");
  }

  @Test
  void rejectsLevelsOutsideCurve() {
    assertThatThrownBy(() -> AbilityRules.durationSeconds(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> AbilityRules.cooldownSeconds(1001))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> AbilityRules.effectiveActive(Skill.MINING, -1, SkillLoadout.empty()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
