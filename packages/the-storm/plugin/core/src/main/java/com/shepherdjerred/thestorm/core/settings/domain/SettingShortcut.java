package com.shepherdjerred.thestorm.core.settings.domain;

/**
 * A preference screen that does not fit the value model, such as the titles a player has unlocked.
 * The settings menu links to its command when the owning module is enabled.
 *
 * @param module the module that owns the command
 * @param command the command to run, without the slash
 * @param label the name shown to players
 * @param description one sentence about what the screen changes
 * @param icon a namespaced Minecraft item key for menus
 */
public record SettingShortcut(
    String module, String command, String label, String description, String icon) {
  public SettingShortcut {
    Catalogs.requireId(module, "shortcut module");
    Catalogs.requireId(command, "shortcut command");
    Catalogs.requireText(label, "shortcut " + command + " label");
    Catalogs.requireText(description, "shortcut " + command + " description");
    Catalogs.requireItem(icon, "shortcut " + command + " icon");
  }
}
