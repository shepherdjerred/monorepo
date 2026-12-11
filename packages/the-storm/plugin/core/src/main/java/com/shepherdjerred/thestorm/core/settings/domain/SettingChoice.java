package com.shepherdjerred.thestorm.core.settings.domain;

/**
 * One choice of an enum setting.
 *
 * @param id the stable lowercase id stored and typed in commands
 * @param label the name shown to players
 */
public record SettingChoice(String id, String label) {
  public SettingChoice {
    Catalogs.requireId(id, "choice id");
    Catalogs.requireText(label, "choice " + id + " label");
  }
}
