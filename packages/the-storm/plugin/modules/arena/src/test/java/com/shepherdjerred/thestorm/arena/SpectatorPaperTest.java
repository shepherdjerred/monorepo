package com.shepherdjerred.thestorm.arena;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import java.nio.file.Path;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SpectatorPaperTest {
  @TempDir Path directory;

  @Test
  void onlyInvitedViewersCanWatchPrivateDuelsAndReturnAtMatchEnd() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var viewer = harness.server.addPlayer("Cara");
      var stranger = harness.server.addPlayer("Dan");
      var home = new Location(harness.world, 37.5, 72, 31.5, 28, -15);
      viewer.teleport(home);
      var gear = ItemStack.of(Material.STONE_AXE);
      viewer.getInventory().setItem(7, gear);
      viewer.setLevel(13);
      harness.until(() -> {
        host.performCommand("duel host 1v1 fair private copper-gulch");
        return ArenaHarness.messages(host).stream()
            .anyMatch(message -> message.contains("Alice is hosting"));
      });
      host.performCommand("duel invite Bob");
      host.performCommand("duel invite Cara");
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      harness.until(() -> rival.getLocation().getBlockZ() == 182);

      stranger.performCommand("duel spectate copper-gulch");
      stranger.performCommand("duel spectate Bob");
      stranger.performCommand("duel spectate");
      assertThat(stranger.getGameMode()).isEqualTo(GameMode.SURVIVAL);
      viewer.performCommand("duel spectate copper-gulch");
      harness.until(() -> viewer.getGameMode() == GameMode.SPECTATOR);
      assertThat(harness.services.require(ArenaPresence.class).arenaOf(viewer.getUniqueId()))
          .contains("copper-gulch");
      assertThat(viewer.getInventory().isEmpty()).isTrue();
      assertContained(harness, viewer, home);

      rival.performCommand("duel leave");
      assertThat(viewer.getLocation()).isEqualTo(home);
      assertThat(viewer.getGameMode()).isEqualTo(GameMode.SURVIVAL);
      assertThat(viewer.getInventory().getItem(7)).isEqualTo(gear);
      assertThat(viewer.getLevel()).isEqualTo(13);
    }
  }

  @Test
  void autoSelectOrFindByFighterAndUseTheClickableExit() {
    try (var harness = ArenaHarness.start(directory)) {
      var red = harness.server.addPlayer("Alice");
      var blue = harness.server.addPlayer("Bob");
      var auto = harness.server.addPlayer("Cara");
      var byName = harness.server.addPlayer("Dan");
      harness.until(() -> {
        red.performCommand("duel host 1v1 fair");
        return ArenaHarness.messages(red).stream()
            .anyMatch(message -> message.contains("Alice is hosting"));
      });
      blue.performCommand("duel join blue");
      red.performCommand("duel ready");
      blue.performCommand("duel ready");
      harness.until(() -> blue.getLocation().getBlockZ() == 182);
      auto.performCommand("duel spectate");
      byName.performCommand("duel spectate bOb");
      harness.until(() ->
          auto.getGameMode() == GameMode.SPECTATOR && byName.getGameMode() == GameMode.SPECTATOR);
      for (var viewer : java.util.List.of(auto, byName)) {
        assertThat(ArenaHarness.messages(viewer)).anyMatch(line -> line.contains("/duel leave"));
        var prompt = new PlayerCommandPreprocessEvent(viewer, "/duel");
        harness.server.getPluginManager().callEvent(prompt);
        assertThat(ArenaHarness.messages(viewer)).anyMatch(line -> line.contains("[Leave]"));
        viewer.performCommand("duel leave");
        assertThat(viewer.getGameMode()).isEqualTo(GameMode.SURVIVAL);
      }
    }
  }

  @Test
  void mobArenaWatcherCannotUseSpawnAndLeaveReturnsToExactOrigin() {
    try (var harness = ArenaHarness.start(directory)) {
      var viewer = harness.server.addPlayer("Alice");
      var home = new Location(harness.world, 37.5, 72, 31.5, -33, 17);
      viewer.teleport(home);
      harness.until(() -> {
        if (viewer.getGameMode() == GameMode.SPECTATOR) return true;
        viewer.performCommand("arena spectate colosseum");
        return false;
      });
      assertContained(harness, viewer, home);
      viewer.performCommand("arena leave");
      assertThat(viewer.getLocation()).isEqualTo(home);
      assertThat(viewer.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    }
  }

  private static void assertContained(ArenaHarness harness, PlayerMock viewer, Location outside) {
    assertThat(viewer.teleport(outside, TeleportCause.SPECTATE)).isFalse();
    assertThat(viewer.teleport(outside, TeleportCause.PLUGIN)).isFalse();
    var command = new PlayerCommandPreprocessEvent(viewer, "/spawn");
    harness.server.getPluginManager().callEvent(command);
    assertThat(command.isCancelled()).isTrue();
  }
}
