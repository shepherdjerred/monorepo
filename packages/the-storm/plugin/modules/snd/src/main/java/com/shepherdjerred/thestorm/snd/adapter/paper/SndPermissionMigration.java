package com.shepherdjerred.thestorm.snd.adapter.paper;

import java.util.Collection;
import java.util.List;
import net.luckperms.api.node.types.PermissionNode;

/** Builds a proposed permission migration without changing LuckPerms state. */
final class SndPermissionMigration {
  private static final String OLD = "thestorm.rwf";
  private static final String NEW = "thestorm.snd";

  private SndPermissionMigration() {}

  record Change(PermissionNode source, PermissionNode destination) {}

  static List<Change> plan(Collection<PermissionNode> directNodes) {
    var sources = directNodes.stream().filter(node -> under(node.getPermission(), OLD)).toList();
    if (!sources.isEmpty()
        && directNodes.stream().anyMatch(node -> under(node.getPermission(), NEW))) {
      throw new IllegalArgumentException("Existing Search and Destroy permissions require review");
    }
    return sources.stream()
        .map(
            node ->
                new Change(
                    node,
                    node.toBuilder()
                        .permission(NEW + node.getPermission().substring(OLD.length()))
                        .build()))
        .toList();
  }

  private static boolean under(String name, String root) {
    return name.equals(root) || name.startsWith(root + ".");
  }
}
