package com.shepherdjerred.thestorm.skills.domain;

/**
 * Decides which skill level-ups deserve a chat line and a sound. Every other level-up shows only on
 * the XP action bar, so steady grinding does not flood chat.
 */
public final class LevelUpAnnouncements {

  /** Every level divisible by this is announced. */
  public static final int MILESTONE_INTERVAL = 10;

  private LevelUpAnnouncements() {}

  /**
   * Whether reaching {@code newLevel} from {@code priorLevel} in {@code skill} crosses a multiple
   * of {@link #MILESTONE_INTERVAL} or unlocks an active ability, perk, or specialization.
   */
  public static boolean worthAnnouncing(Skill skill, int priorLevel, int newLevel) {
    SkillPerks.valid(priorLevel);
    SkillPerks.valid(newLevel);
    if (newLevel <= priorLevel) {
      return false;
    }
    if (newLevel / MILESTONE_INTERVAL > priorLevel / MILESTONE_INTERVAL) {
      return true;
    }
    for (var ability : AbilityRules.forSkill(skill)) {
      if (crosses(ability.unlockLevel(), priorLevel, newLevel)) {
        return true;
      }
    }
    for (var perk : SkillPerkCatalog.forSkill(skill)) {
      if (crosses(perk.unlockLevel(), priorLevel, newLevel)) {
        return true;
      }
    }
    return false;
  }

  private static boolean crosses(int unlockLevel, int priorLevel, int newLevel) {
    return unlockLevel > priorLevel && unlockLevel <= newLevel;
  }
}
