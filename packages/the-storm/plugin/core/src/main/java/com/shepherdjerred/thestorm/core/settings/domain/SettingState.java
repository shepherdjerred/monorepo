package com.shepherdjerred.thestorm.core.settings.domain;

/** What one player sees for one setting right now. */
public sealed interface SettingState {

  /** The player's current value. */
  record Available(SettingValue value) implements SettingState {}

  /**
   * The setting does not apply to this player now, such as Discord messages for an unlinked
   * account.
   *
   * @param reason a player-facing sentence explaining why
   */
  record Unavailable(String reason) implements SettingState {
    public Unavailable {
      if (reason.isBlank()) {
        throw new IllegalArgumentException("An unavailable setting needs a reason");
      }
    }
  }
}
