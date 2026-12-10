package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import java.nio.file.Path;
import org.bukkit.Location;
import org.bukkit.World;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class SpawnTownRegionTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/towns.yml");

  private ServerMock server;
  private World world;
  private World frontier;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    frontier = server.addSimpleWorld("frontier");
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void theShippedSpawnRegionCoversBothCuboidsAtAnyHeightOnlyInTheMainWorld() {
    var spawnTown = SpawnTownRegion.of(ConfigFiles.load(SHIPPED, TownsConfig.class).regions());

    assertThat(spawnTown.contains(new Location(world, 0, 70, 0))).isTrue();
    assertThat(spawnTown.contains(new Location(world, 180, 70, -100))).isTrue();
    assertThat(spawnTown.contains(new Location(world, 0, 400, 0))).isTrue();
    assertThat(spawnTown.contains(new Location(world, 0, -90, 0))).isTrue();
    // The Colosseum sits beside the annex but is its own region.
    assertThat(spawnTown.contains(new Location(world, 200, 70, 0))).isFalse();
    assertThat(spawnTown.contains(new Location(world, -500, 70, 0))).isFalse();
    assertThat(spawnTown.contains(new Location(frontier, 0, 70, 0))).isFalse();
  }

  @Test
  void aConfigurationWithoutSpawnTownIsRejected() {
    var regions =
        ConfigFiles.load(SHIPPED, TownsConfig.class).regions().stream()
            .filter(region -> !region.id().equals("spawn"))
            .toList();

    assertThatThrownBy(() -> SpawnTownRegion.of(regions))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("Spawn Town");
  }
}
