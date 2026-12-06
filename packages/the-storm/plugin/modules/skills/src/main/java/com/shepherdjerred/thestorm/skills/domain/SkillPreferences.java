package com.shepherdjerred.thestorm.skills.domain;

/** Per-player UI, feedback, and active ability trigger preferences. */
public record SkillPreferences(
    DefaultView defaultView,
    boolean actionBarXp,
    boolean bossBarEnabled,
    boolean soundsEnabled,
    AbilityTrigger abilityTrigger) {

  /** Preferred view opened by {@code /skills}. */
  public enum DefaultView {
    GUI,
    CHAT
  }

  /** Input gesture that arms an active skill ability. */
  public enum AbilityTrigger {
    RIGHT_CLICK,
    SNEAK_RIGHT_CLICK,
    DISABLED
  }

  /** Standard preferences for players who have not customized their settings. */
  public static SkillPreferences defaults() {
    return new SkillPreferences(DefaultView.GUI, true, true, true, AbilityTrigger.RIGHT_CLICK);
  }
}
