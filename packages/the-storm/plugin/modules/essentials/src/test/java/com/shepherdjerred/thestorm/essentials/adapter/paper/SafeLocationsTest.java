package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class SafeLocationsTest {
  private ServerMock server;
  private WorldMock world;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void hazardousOriginalColumnUsesSafeAdjacentColumn() {
    for (var y = world.getMinHeight(); y <= 90; y++) {
      world.getBlockAt(0, y, 0).setType(Material.LAVA);
    }
    world.getBlockAt(1, 63, 0).setType(Material.STONE);

    var safe = SafeLocations.nearestSafe(new Location(world, 0.5, 64, 0.5));

    assertThat(safe).isPresent();
    assertThat(safe.orElseThrow().toVector())
        .isEqualTo(new Location(world, 1.5, 64, 0.5).toVector());
  }

  @Test
  void returnSearchSkipsDeniedFloorAndKeepsFacing() {
    world.getBlockAt(0, 63, 0).setType(Material.STONE);
    world.getBlockAt(1, 63, 0).setType(Material.STONE);
    var original = new Location(world, 0.5, 64, 0.5, 131, -24);
    var result = SafeLocations.nearestSafe(original, spot -> spot.getBlockX() == 1);
    assertThat(result).contains(new Location(world, 1.5, 64, 0.5, 131, -24));
  }

  @Test
  void netherBelowRoofNeverTeleportsOntoBedrockRoof() {
    var nether = netherWorld();
    fillSolidUnderRoof(nether, 8);
    nether.getBlockAt(0, 15, 0).setType(Material.LAVA);

    var safe = SafeLocations.nearestSafe(new Location(nether, 0.5, 15, 0.5));

    assertThat(safe).isEmpty();
  }

  @Test
  void netherTunnelDeathLandsInAdjacentDryTunnelInsteadOfHighLedgeOrRoof() {
    var nether = netherWorld();
    fillSolidUnderRoof(nether, 8);
    nether.getBlockAt(0, 15, 0).setType(Material.LAVA);
    // Open cavern directly above at y=98..100, and dry tunnel two blocks away at (2, 15, 0).
    nether.getBlockAt(0, 98, 0).setType(Material.AIR);
    nether.getBlockAt(0, 99, 0).setType(Material.AIR);
    nether.getBlockAt(2, 15, 0).setType(Material.AIR);
    nether.getBlockAt(2, 16, 0).setType(Material.AIR);

    var safe = SafeLocations.nearestSafe(new Location(nether, 0.5, 15, 0.5));

    assertThat(safe).isPresent();
    assertThat(safe.orElseThrow().toVector())
        .isEqualTo(new Location(nether, 2.5, 15, 0.5).toVector());
  }

  @Test
  void netherRoofDestinationStaysOnRoof() {
    var nether = netherWorld();
    fillSolidUnderRoof(nether, 8);
    // Carve an open spot underneath; a roof teleport must stay on the roof, not drop below bedrock.
    nether.getBlockAt(0, 120, 0).setType(Material.AIR);
    nether.getBlockAt(0, 121, 0).setType(Material.AIR);

    var roofSpot = new Location(nether, 0.5, 128, 0.5);
    assertThat(SafeLocations.isSafe(roofSpot)).isTrue();
    assertThat(SafeLocations.nearestSafe(roofSpot).orElseThrow().toVector())
        .isEqualTo(roofSpot.toVector());

    // Even if (0, 128, 0) has lava, it steps laterally on the roof rather than dropping below
    // y=128.
    nether.getBlockAt(0, 128, 0).setType(Material.LAVA);
    var shifted = SafeLocations.nearestSafe(roofSpot);
    assertThat(shifted).isPresent();
    assertThat(shifted.orElseThrow().getBlockY()).isEqualTo(128);
  }

  private WorldMock netherWorld() {
    var nether = new WorldMock(Material.AIR, 0, 256, 0);
    nether.setName("world_nether");
    nether.setEnvironment(World.Environment.NETHER);
    server.addWorld(nether);
    return nether;
  }

  private static void fillSolidUnderRoof(WorldMock nether, int radius) {
    for (var x = -radius; x <= radius; x++) {
      for (var z = -radius; z <= radius; z++) {
        for (var y = 0; y <= 126; y++) {
          nether.getBlockAt(x, y, z).setType(Material.NETHERRACK);
        }
        nether.getBlockAt(x, 127, z).setType(Material.BEDROCK);
      }
    }
  }
}
