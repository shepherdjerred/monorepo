package com.shepherdjerred.thestorm.snd.adapter.paper;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import net.luckperms.api.context.ImmutableContextSet;
import net.luckperms.api.node.types.PermissionNode;
import org.jspecify.annotations.Nullable;

/** Builds a proposed permission migration without changing LuckPerms state. */
final class SndPermissionMigration {
  private static final List<Map.Entry<String, String>> NAMESPACES =
      List.of(
          Map.entry("thestorm.rwf", "thestorm.snd"),
          Map.entry("thestorm.rwfbots", "thestorm.sndbots"));

  private SndPermissionMigration() {}

  record Change(PermissionNode source, PermissionNode destination) {}

  private record Remapped(String sourceRoot, String destination) {}

  private record ScopeKey(String permission, @Nullable ImmutableContextSet contexts) {}

  private record Outcome(boolean value, @Nullable Instant expiry) {}

  static List<Change> plan(Collection<PermissionNode> directNodes) {
    var existingBySourceRoot = new LinkedHashMap<String, Boolean>();
    for (var namespace : NAMESPACES) {
      existingBySourceRoot.put(
          namespace.getKey(),
          directNodes.stream().anyMatch(node -> under(node.getPermission(), namespace.getValue())));
    }
    var planned = new LinkedHashMap<ScopeKey, Outcome>();
    var changes = new ArrayList<Change>();
    for (var node : directNodes) {
      var mapped = remap(node.getPermission());
      if (mapped == null) continue;
      if (Boolean.TRUE.equals(existingBySourceRoot.get(mapped.sourceRoot()))) {
        throw new IllegalArgumentException(
            "Existing Search and Destroy permissions require review");
      }
      var scope = new ScopeKey(mapped.destination(), node.getContexts());
      var outcome = new Outcome(node.getValue(), node.getExpiry());
      var previous = planned.putIfAbsent(scope, outcome);
      if (previous != null) {
        if (!Objects.equals(previous, outcome)) {
          throw new IllegalArgumentException(
              "Conflicting Search and Destroy permissions require review");
        }
        continue;
      }
      changes.add(new Change(node, node.toBuilder().permission(mapped.destination()).build()));
    }
    return List.copyOf(changes);
  }

  private static @Nullable Remapped remap(String permission) {
    for (var namespace : NAMESPACES) {
      var oldRoot = namespace.getKey();
      if (under(permission, oldRoot)) {
        return new Remapped(oldRoot, namespace.getValue() + permission.substring(oldRoot.length()));
      }
    }
    return null;
  }

  private static boolean under(String name, String root) {
    return name.equals(root) || name.startsWith(root + ".");
  }
}
