package com.shepherdjerred.thestorm.skylands.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.util.List;
import org.bukkit.generator.ChunkGenerator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.plugin.PluginMock;

final class SkylandsWorldsTest {
  private static final SkylandsConfig CONFIG = new SkylandsConfig("skylands", 1731, "isles-v1", 1);

  private ServerMock server;
  private PluginMock plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    plugin = MockBukkit.createMockPlugin();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aGeneratorThatCannotStartLeavesTheWorldAbsent() {
    var opened =
        SkylandsWorlds.open(
            plugin,
            CONFIG,
            () -> {
              throw new IllegalStateException("damaged prefab");
            });

    assertThat(opened).isEmpty();
    assertThat(server.getWorld("skylands")).isNull();
  }

  @Test
  void aWorldWithoutASafeSpawnIsUnloadedAgain() {
    var terrain =
        new SkylandsTerrain(
            new ChunkGenerator() {},
            world -> {
              throw new IllegalStateException("no arrival in " + world.getName());
            },
            new SkylandsTerrain.Sites(
                new SkylandsPlaces(List.of(), List.of()), new SkylandsSpots(List.of())));

    assertThat(SkylandsWorlds.open(plugin, CONFIG, () -> terrain)).isEmpty();
    assertThat(server.getWorld("skylands")).isNull();
  }
}
