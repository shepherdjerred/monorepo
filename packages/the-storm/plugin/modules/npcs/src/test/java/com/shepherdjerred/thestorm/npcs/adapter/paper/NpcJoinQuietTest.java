package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.bukkit.Location;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class NpcJoinQuietTest {

  @TempDir Path directory;
  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aPlayerWhoJustJoinedHearsNoChatterUntilTheQuietTimePasses() throws IOException {
    var world = server.addSimpleWorld("world");
    NpcsTestPlugin.directory = directory;
    Files.writeString(directory.resolve("npcs-presentation.yml"), "outfits: {}\npets: {}\n");
    Files.writeString(
        Files.createDirectories(directory.resolve("npcs")).resolve("test.yml"),
        """
        places: {}
        skins: {}
        schedules: {}
        dialogues: {}
        npcs:
          nat:
            name: Nat
            description: Test
            skin: none
            home: { world: "%s", x: 0.5, y: 64.0, z: 0.5, yaw: 0.0, pitch: 0.0 }
            pose: sneaking
            mount: none
            roles: [test]
            schedule: none
            dialogue: none
            trainer: none
            activeWhen: always
        """
            .formatted(world.getKey().asString()));
    Files.writeString(
        directory.resolve("npcs-ambience.yml"),
        """
        particleRadius: 16.0
        chatterRadius: 12.0
        banterRadius: 7.0
        giftProximityRadius: 5.0
        playerQuietSeconds: 5
        barkCooldownMinSeconds: 1
        barkCooldownMaxSeconds: 2
        banterCooldownMinSeconds: 180
        banterCooldownMaxSeconds: 300
        profiles:
          nat: { effect: none, barks: ["Fine weather."] }
        gifts: {}
        banter: []
        """);
    MockBukkit.loadWith(
        NpcsTestPlugin.class,
        new PluginDescriptionFile("TheStorm", "test", NpcsTestPlugin.class.getName()));
    server.getScheduler().performTicks(1);
    var player = server.addPlayer("Alice");
    player.teleport(new Location(world, 1.5, 64, 0.5));

    server.getScheduler().performTicks(80);
    assertThat(player.nextMessage()).isNull();

    server.getScheduler().performTicks(60);
    assertThat(player.nextMessage()).contains("Fine weather.");
  }
}
