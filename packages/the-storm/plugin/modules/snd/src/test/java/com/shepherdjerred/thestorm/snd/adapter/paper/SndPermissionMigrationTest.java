package com.shepherdjerred.thestorm.snd.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import net.luckperms.api.context.ImmutableContextSet;
import net.luckperms.api.node.types.PermissionNode;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

final class SndPermissionMigrationTest {
  private record Properties(
      String name,
      boolean value,
      @Nullable Instant expiry,
      ImmutableContextSet context,
      @Nullable Object metadata) {}

  @Test
  void plansGrantsDeniesBotsAndWildcardsWithoutLosingProperties() {
    var context = contextSet("world=rwf");
    var metadata = new Object();
    var expiry = Instant.parse("2030-01-01T00:00:00Z");
    var grant = new Properties("thestorm.rwf.play", true, expiry, context, metadata);
    var deny = new Properties("thestorm.rwf.admin.*", false, expiry, context, metadata);
    var bots = new Properties("thestorm.rwfbots.admin", true, null, context, metadata);

    var changes = SndPermissionMigration.plan(List.of(node(grant), node(deny), node(bots)));

    assertThat(changes).hasSize(3);
    assertThat(properties(changes.get(0).destination()))
        .isEqualTo(new Properties("thestorm.snd.play", true, expiry, context, metadata));
    assertThat(properties(changes.get(1).destination()))
        .isEqualTo(new Properties("thestorm.snd.admin.*", false, expiry, context, metadata));
    assertThat(properties(changes.get(2).destination()))
        .isEqualTo(new Properties("thestorm.sndbots.admin", true, null, context, metadata));
  }

  @Test
  void deduplicatesIdenticalNodesKeepsDistinctContextsAndRejectsConflicts() {
    var global = contextSet("global");
    var world = contextSet("world=rwf");
    var expiry = Instant.parse("2030-01-01T00:00:00Z");
    var playGlobal = node(new Properties("thestorm.rwf.play", true, expiry, global, null));
    var playGlobalCopy = node(new Properties("thestorm.rwf.play", true, expiry, global, null));
    var playWorld = node(new Properties("thestorm.rwf.play", true, expiry, world, null));

    var changes = SndPermissionMigration.plan(List.of(playGlobal, playGlobalCopy, playWorld));
    assertThat(changes).hasSize(2);
    assertThat(properties(changes.get(0).destination()))
        .isEqualTo(new Properties("thestorm.snd.play", true, expiry, global, null));
    assertThat(properties(changes.get(1).destination()))
        .isEqualTo(new Properties("thestorm.snd.play", true, expiry, world, null));

    var conflictingDeny = node(new Properties("thestorm.rwf.play", false, expiry, global, null));
    assertThatThrownBy(() -> SndPermissionMigration.plan(List.of(playGlobal, conflictingDeny)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("Conflicting");
  }

  @Test
  void rejectsExistingDestinationAndLeavesOtherNamespacesAlone() {
    var empty = contextSet("empty");
    var old = node(new Properties("thestorm.rwf.*", false, null, empty, null));
    var existing = node(new Properties("thestorm.snd.play", true, null, empty, null));
    var oldBots = node(new Properties("thestorm.rwfbots.admin", true, null, empty, null));
    var existingBots = node(new Properties("thestorm.sndbots.admin", true, null, empty, null));
    assertThatThrownBy(() -> SndPermissionMigration.plan(List.of(old, existing)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SndPermissionMigration.plan(List.of(oldBots, existingBots)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(SndPermissionMigration.plan(List.of(old, existingBots))).hasSize(1);
    assertThat(SndPermissionMigration.plan(List.of(existing))).isEmpty();
    assertThat(
            SndPermissionMigration.plan(
                List.of(node(new Properties("thestorm.rwfish.play", true, null, empty, null)))))
        .isEmpty();
  }

  private static ImmutableContextSet contextSet(String label) {
    return (ImmutableContextSet)
        Proxy.newProxyInstance(
            ImmutableContextSet.class.getClassLoader(),
            new Class<?>[] {ImmutableContextSet.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "equals" ->
                      args != null
                          && args.length == 1
                          && args[0] != null
                          && Proxy.isProxyClass(args[0].getClass())
                          && Objects.equals(label, Proxy.getInvocationHandler(args[0]).toString());
                  case "hashCode" -> label.hashCode();
                  case "toString" -> label;
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  private static PermissionNode node(Properties properties) {
    return (PermissionNode)
        Proxy.newProxyInstance(
            PermissionNode.class.getClassLoader(),
            new Class<?>[] {PermissionNode.class},
            new NodeHandler(properties));
  }

  private record NodeHandler(Properties properties) implements InvocationHandler {
    @Override
    public @Nullable Object invoke(Object proxy, Method method, @Nullable Object[] args) {
      return switch (method.getName()) {
        case "getPermission" -> properties.name();
        case "getValue" -> properties.value();
        case "getExpiry" -> properties.expiry();
        case "getContexts" -> properties.context();
        case "toBuilder" -> builder(properties);
        case "equals" ->
            args != null
                && args.length == 1
                && args[0] != null
                && Proxy.isProxyClass(args[0].getClass())
                && Proxy.getInvocationHandler(args[0]) instanceof NodeHandler other
                && properties.equals(other.properties);
        case "hashCode" -> properties.hashCode();
        case "toString" -> properties.toString();
        default -> throw new UnsupportedOperationException(method.getName());
      };
    }
  }

  private static PermissionNode.Builder builder(Properties properties) {
    var name = new String[] {properties.name()};
    return (PermissionNode.Builder)
        Proxy.newProxyInstance(
            PermissionNode.class.getClassLoader(),
            new Class<?>[] {PermissionNode.Builder.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "permission" -> {
                    name[0] = (String) Objects.requireNonNull(args)[0];
                    yield proxy;
                  }
                  case "build" ->
                      node(
                          new Properties(
                              name[0],
                              properties.value(),
                              properties.expiry(),
                              properties.context(),
                              properties.metadata()));
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  private static Properties properties(PermissionNode node) {
    return ((NodeHandler) Proxy.getInvocationHandler(node)).properties();
  }
}
