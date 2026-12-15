package com.shepherdjerred.thestorm.reset.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.reset.app.PendingResets;
import com.shepherdjerred.thestorm.reset.domain.ResetConfig;
import java.lang.reflect.Proxy;
import java.util.Set;
import java.util.UUID;
import org.bukkit.command.BlockCommandSender;
import org.bukkit.command.CommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** {@code /reset} access and the login gate on MockBukkit. */
final class ResetPaperTest {

  private static final UUID ALLOWED = new UUID(0, 1);
  private static final UUID PERMITTED = new UUID(0, 2);
  private static final UUID OTHER = new UUID(0, 3);
  private static final ResetConfig CONFIG = new ResetConfig(Set.of(ALLOWED));

  private ServerMock server;
  private Plugin plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    plugin = MockBukkit.createMockPlugin("TheStorm");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private PlayerMock join(String name, UUID id) {
    var player = new PlayerMock(server, name, id);
    server.addPlayer(player);
    return player;
  }

  @Test
  void anAllowListedPlayerWithoutThePermissionMayReset() {
    var player = join("XiguaJerred", ALLOWED);

    assertThat(player.hasPermission(ResetCommands.PERMISSION)).isFalse();
    assertThat(ResetCommands.allowed(player, CONFIG)).isTrue();
  }

  @Test
  void aPermittedPlayerOutsideTheAllowListMayReset() {
    var player = join("Staff", PERMITTED);
    player.addAttachment(plugin, ResetCommands.PERMISSION, true);

    assertThat(ResetCommands.allowed(player, CONFIG)).isTrue();
  }

  @Test
  void anyOtherPlayerMayNotReset() {
    assertThat(ResetCommands.allowed(join("Visitor", OTHER), CONFIG)).isFalse();
  }

  @Test
  void theConsoleMayReset() {
    assertThat(ResetCommands.allowed(server.getConsoleSender(), CONFIG)).isTrue();
  }

  @Test
  void rconMayReset() {
    assertThat(ResetCommands.allowed(sender(RemoteConsoleCommandSender.class), CONFIG)).isTrue();
  }

  @Test
  void commandBlocksAndOtherNonConsoleSendersMayNotReset() {
    assertThat(ResetCommands.allowed(sender(BlockCommandSender.class), CONFIG)).isFalse();
  }

  private static <T extends CommandSender> T sender(Class<T> type) {
    return type.cast(
        Proxy.newProxyInstance(
            type.getClassLoader(), new Class<?>[] {type}, (ignored, method, args) -> null));
  }

  @Test
  void theLoginGateRefusesAPendingResetAndAdmitsEveryoneElse() {
    var pending = new PendingResets();
    server.getPluginManager().registerEvents(new ResetLoginGate(pending), plugin);
    pending.load(Set.of(ALLOWED));

    join("XiguaJerred", ALLOWED);
    join("Visitor", OTHER);

    assertThat(server.getPlayer(ALLOWED)).isNull();
    assertThat(server.getPlayer(OTHER)).isNotNull();
  }

  @Test
  void theLoginGateRefusesEveryoneUntilMarkersLoad() {
    server.getPluginManager().registerEvents(new ResetLoginGate(new PendingResets()), plugin);

    join("Visitor", OTHER);

    assertThat(server.getPlayer(OTHER)).isNull();
  }
}
