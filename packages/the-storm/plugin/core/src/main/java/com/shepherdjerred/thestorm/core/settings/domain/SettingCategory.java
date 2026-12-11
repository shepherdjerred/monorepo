package com.shepherdjerred.thestorm.core.settings.domain;

/**
 * A group of settings shown together.
 *
 * @param id the stable lowercase id
 * @param label the name shown to players
 * @param description one sentence about what the group holds
 * @param icon a namespaced Minecraft item key for menus
 */
public record SettingCategory(String id, String label, String description, String icon) {
  public SettingCategory {
    Catalogs.requireId(id, "category id");
    Catalogs.requireText(label, "category " + id + " label");
    Catalogs.requireText(description, "category " + id + " description");
    Catalogs.requireItem(icon, "category " + id + " icon");
  }
}
