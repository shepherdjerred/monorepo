package com.shepherdjerred.thestorm.snd.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.time.Instant;
import java.util.List;
import net.luckperms.api.node.types.PermissionNode;
import org.junit.jupiter.api.Test;
import org.jspecify.annotations.Nullable;

final class SndPermissionMigrationTest {
  private record Properties(
      String name,
      boolean value,
      @Nullable Instant expiry,
      @Nullable Object context,
      @Nullable Object metadata) {}

  @Test
  void plansGrantsDeniesAndWildcardsWithoutLosingProperties() {
    var context = new Object();
    var metadata = new Object();
    var expiry = Instant.parse("2030-01-01T00:00:00Z");
    var grant = new Properties("thestorm.rwf.play", true, expiry, context, metadata);
    var deny = new Properties("thestorm.rwf.admin.*", false, expiry, context, metadata);

    var changes = SndPermissionMigration.plan(List.of(node(grant), node(deny)));

    assertThat(properties(changes.get(0).destination()))
        .isEqualTo(new Properties("thestorm.snd.play", true, expiry, context, metadata));
    assertThat(properties(changes.get(1).destination()))
        .isEqualTo(new Properties("thestorm.snd.admin.*", false, expiry, context, metadata));
  }

  @Test
  void rejectsExistingDestinationAndLeavesOtherNamespacesAlone() {
    var old = node(new Properties("thestorm.rwf.*", false, null, null, null));
    var existing = node(new Properties("thestorm.snd.play", true, null, null, null));
    assertThatThrownBy(() -> SndPermissionMigration.plan(List.of(old, existing)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(SndPermissionMigration.plan(List.of(existing))).isEmpty();
    assertThat(
            SndPermissionMigration.plan(
                List.of(node(new Properties("thestorm.rwfish.play", true, null, null, null)))))
        .isEmpty();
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
    public Object invoke(Object proxy, Method method, Object[] args) {
      return switch (method.getName()) {
        case "getPermission" -> properties.name();
        case "toBuilder" -> builder(properties);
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
            (proxy, method, args) -> switch (method.getName()) {
              case "permission" -> {
                name[0] = (String) args[0];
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
