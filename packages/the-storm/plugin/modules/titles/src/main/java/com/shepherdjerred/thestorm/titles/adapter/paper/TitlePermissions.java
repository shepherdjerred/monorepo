package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/**
 * Registers each permission title's node, which defaults to false so operator status alone never
 * grants one (staff receive them through a LuckPerms group), and the operator-default {@link
 * #ADMIN} node for staff title tools.
 */
final class TitlePermissions {

  /** Staff title tools: {@code /title og reset <player>}. */
  static final String ADMIN = "thestorm.titles.admin";

  private final PluginManager manager;
  private final List<Permission> registered = new ArrayList<>();

  TitlePermissions(PluginManager manager) {
    this.manager = manager;
  }

  void register() {
    var admin = new Permission(ADMIN, TitlesCopy.permissionAdmin(), PermissionDefault.OP);
    manager.addPermission(admin);
    registered.add(admin);
    for (var definition : TitleCatalog.all()) {
      if (definition.meta().source() == TitleSource.PERMISSION) {
        var permission =
            new Permission(
                definition.meta().requirementKey(),
                TitlesCopy.permissionTitle(definition.displayName()),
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
