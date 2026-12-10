package com.shepherdjerred.thestorm.returning.adapter.paper;

import java.util.ArrayList;
import java.util.List;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/** The returning module's permissions: {@code /legacy} is for operators. */
public final class ReturningPermissions {

  public static final String ADMIN = "thestorm.returning.admin";

  private final PluginManager manager;
  private final List<Permission> registered = new ArrayList<>();

  public ReturningPermissions(PluginManager manager) {
    this.manager = manager;
  }

  public void register() {
    add(ADMIN, "Check, grant and remove legacy (OG) player status", PermissionDefault.OP);
  }

  private void add(String name, String description, PermissionDefault fallback) {
    var permission = new Permission(name, description, fallback);
    manager.addPermission(permission);
    registered.add(permission);
  }

  public void unregister() {
    registered.forEach(manager::removePermission);
    registered.clear();
  }
}
