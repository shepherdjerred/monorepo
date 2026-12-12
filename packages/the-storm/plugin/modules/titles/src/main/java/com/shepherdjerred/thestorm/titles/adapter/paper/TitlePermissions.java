package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/**
 * Registers each permission title's node, which defaults to false so operator status alone never
 * grants one (staff receive them through a LuckPerms group).
 */
final class TitlePermissions {

  private final PluginManager manager;
  private final TitleCatalog catalog;
  private final List<Permission> registered = new ArrayList<>();

  TitlePermissions(PluginManager manager, TitleCatalog catalog) {
    this.manager = manager;
    this.catalog = catalog;
  }

  void register() {
    for (var definition : catalog.all()) {
      if (definition.meta().source() == TitleSource.PERMISSION) {
        var permission =
            new Permission(
                definition.meta().requirementKey(),
                "Show the " + definition.displayName() + " chat title",
                PermissionDefault.FALSE);
        manager.addPermission(permission);
        registered.add(permission);
      }
    }
  }

  void unregister() {
    registered.forEach(manager::removePermission);
    registered.clear();
  }
}
