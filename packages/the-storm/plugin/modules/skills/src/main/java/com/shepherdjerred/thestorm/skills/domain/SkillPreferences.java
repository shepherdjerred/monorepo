package com.shepherdjerred.thestorm.skills.domain;

/**
 * Per-player UI, feedback, active ability trigger, chat, and master-switch preferences.
 *
 * @param chatNotifications whether milestone level-ups and other remaining skill lines reach chat
 * @param skillsEnabled whether abilities, passives, and personal skill notifications are on; XP
 *     still accrues while off
 * @param hintShown whether the one-time "Too noisy? /skills settings" hint was already shown
 */
public record SkillPreferences(
    DefaultView defaultView,
    boolean actionBarXp,
    boolean bossBarEnabled,
    boolean soundsEnabled,
    AbilityTrigger abilityTrigger,
    boolean chatNotifications,
    boolean skillsEnabled,
    boolean hintShown) {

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
    return new SkillPreferences(
        DefaultView.GUI, true, true, true, AbilityTrigger.RIGHT_CLICK, true, true, false);
  }

  public SkillPreferences withDefaultView(DefaultView value) {
    return new SkillPreferences(
        value,
        actionBarXp,
        bossBarEnabled,
        soundsEnabled,
        abilityTrigger,
        chatNotifications,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withActionBarXp(boolean value) {
    return new SkillPreferences(
        defaultView,
        value,
        bossBarEnabled,
        soundsEnabled,
        abilityTrigger,
        chatNotifications,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withBossBarEnabled(boolean value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        value,
        soundsEnabled,
        abilityTrigger,
        chatNotifications,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withSoundsEnabled(boolean value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        bossBarEnabled,
        value,
        abilityTrigger,
        chatNotifications,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withAbilityTrigger(AbilityTrigger value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        bossBarEnabled,
        soundsEnabled,
        value,
        chatNotifications,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withChatNotifications(boolean value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        bossBarEnabled,
        soundsEnabled,
        abilityTrigger,
        value,
        skillsEnabled,
        hintShown);
  }

  public SkillPreferences withSkillsEnabled(boolean value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        bossBarEnabled,
        soundsEnabled,
        abilityTrigger,
        chatNotifications,
        value,
        hintShown);
  }

  public SkillPreferences withHintShown(boolean value) {
    return new SkillPreferences(
        defaultView,
        actionBarXp,
        bossBarEnabled,
        soundsEnabled,
        abilityTrigger,
        chatNotifications,
        skillsEnabled,
        value);
  }
}
