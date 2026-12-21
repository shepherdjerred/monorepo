package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import io.papermc.paper.event.entity.EntityCollideWithEntityEvent;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Wolf;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.entity.PlayerLeashEntityEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.junit.jupiter.api.Test;

/** Regression tests for the holes the re-review of the grief fixes found. */
final class ReReviewRegressionTest extends AegisServer {

  // 1: redstone one block further.

  @Test
  void aPistonCannotPushAPowerSourceAgainstATown() {
    var piston = block(WILD_X - 3, Y, Z);
    var redstoneBlock = block(WILD_X - 2, Y, Z);
    redstoneBlock.setType(Material.REDSTONE_BLOCK);
    var stone = block(WILD_X - 1, Y, Z);
    stone.setType(Material.STONE);

    // The redstone block would land at WILD_X - 1, not touching Aegis: fine.
    assertThat(
            call(new BlockPistonExtendEvent(piston, List.of(redstoneBlock), BlockFace.EAST))
                .isCancelled())
        .isFalse();
    // Pushed one further it would touch Aegis and power it.
    var closer = block(WILD_X - 1, Y, Z);
    closer.setType(Material.REDSTONE_BLOCK);
    assertThat(
            call(new BlockPistonExtendEvent(
                    block(WILD_X - 2, Y, Z), List.of(closer), BlockFace.EAST))
                .isCancelled())
        .isTrue();
  }

  // 4: borrowed culprits and other people's pets.

  @Test
  void nobodyLeadsAnotherPlayersPetAnywhere() {
    var wolf = world.spawn(new Location(world, 500, Y, 500), Wolf.class);
    wolf.setOwner(alice);

    assertThat(call(new PlayerLeashEntityEvent(wolf, bob, bob, EquipmentSlot.HAND)).isCancelled())
        .isTrue();
    assertThat(
            call(new PlayerLeashEntityEvent(wolf, alice, alice, EquipmentSlot.HAND)).isCancelled())
        .isFalse();
  }

  @Test
  void aRiddenMountShovesATownsAnimalForItsRider() {
    var pig = world.spawnEntity(new Location(world, WILD_X, Y, Z), EntityType.PIG);
    var townCow = world.spawnEntity(new Location(world, CLAIM_X, Y, Z), EntityType.COW);
    pig.addPassenger(bob);

    assertThat(call(new EntityCollideWithEntityEvent(pig, townCow)).isCancelled())
        .as("a ridden pig shoves the town's cow for its rider")
        .isTrue();
  }

  // 8: logging in inside a town stays put; respawning at a bed inside a town redirects safely.

  @Test
  void anOutsiderLoggingInInsideATownStaysWhereTheyLoggedOut() {
    bob.setLocation(new Location(world, 170, Y, Z));
    bob.disconnect();

    bob.reconnect();

    assertThat(bob.isOnline()).isTrue();
    assertThat(bob.getLocation().getBlockX()).isEqualTo(170);
    alice.setLocation(new Location(world, 170, Y, Z));
    alice.disconnect();
    alice.reconnect();
    assertThat(alice.getLocation().getBlockX()).isEqualTo(170);
  }

  @Test
  void anOutsiderRespawningInATownMovesToNearestLoadedWilderness() {
    world.loadChunk(9, 10);
    var event =
        new PlayerRespawnEvent(
            bob,
            new Location(world, 170, Y, Z),
            true,
            false,
            false,
            PlayerRespawnEvent.RespawnReason.DEATH);

    call(event);

    assertThat(bob.isOnline()).isTrue();
    assertThat(event.getRespawnLocation().getBlockX() >> 4).isEqualTo(9);
    assertThat(event.getRespawnLocation().getBlockZ() >> 4).isEqualTo(10);
  }

  @Test
  void anOutsiderRespawningInATownFallsBackToLoadedWorldSpawnWithoutKicking() {
    var spawn = world.getSpawnLocation();
    var spawnChunkX = spawn.getBlockX() >> 4;
    var spawnChunkZ = spawn.getBlockZ() >> 4;
    for (var chunk : world.getLoadedChunks()) {
      if (chunk.getX() != spawnChunkX || chunk.getZ() != spawnChunkZ) {
        world.unloadChunk(chunk.getX(), chunk.getZ());
      }
    }

    var event =
        new PlayerRespawnEvent(
            bob,
            new Location(world, 170, Y, Z),
            true,
            false,
            false,
            PlayerRespawnEvent.RespawnReason.DEATH);

    call(event);

    assertThat(bob.isOnline()).isTrue();
    assertThat(event.getRespawnLocation().getWorld()).isEqualTo(world);
    assertThat(event.getRespawnLocation().getBlockX()).isEqualTo(spawn.getBlockX());
    assertThat(event.getRespawnLocation().getBlockZ()).isEqualTo(spawn.getBlockZ());
  }

  @Test
  void anOutsiderRespawningInASecondaryWorldWithUnsafeSpawnFallsBackToPrimarySpawn()
      throws InterruptedException {
    var frontier = server.getWorld("frontier");
    assertThat(frontier).isNotNull();
    var charlie = server.addPlayer("Charlie");
    plugin.know(charlie.getUniqueId(), "Charlie");
    charlie.addAttachment(
        plugin, com.shepherdjerred.thestorm.tracks.app.Track.GOVERNOR.permission(1), true);
    assertThat(server.dispatchCommand(charlie, "town create Outpost")).isTrue();
    awaitLine(charlie, "Founded Outpost");
    charlie.teleport(new Location(frontier, 4094, Y, 4846));
    assertThat(server.dispatchCommand(charlie, "claim")).isTrue();
    awaitLine(charlie, "Claimed chunk 255, 302 for Outpost.");

    var frontierSpawn = frontier.getSpawnLocation();
    for (var y = frontier.getMinHeight(); y < frontier.getMaxHeight(); y++) {
      var block = frontier.getBlockAt(frontierSpawn.getBlockX(), y, frontierSpawn.getBlockZ());
      block.setType(y <= 62 ? Material.WATER : Material.AIR);
    }
    var frontierSpawnChunkX = frontierSpawn.getBlockX() >> 4;
    var frontierSpawnChunkZ = frontierSpawn.getBlockZ() >> 4;
    for (var chunk : frontier.getLoadedChunks()) {
      if (chunk.getX() != frontierSpawnChunkX || chunk.getZ() != frontierSpawnChunkZ) {
        frontier.unloadChunk(chunk.getX(), chunk.getZ());
      }
    }
    var primarySpawn = world.getSpawnLocation();

    var event =
        new PlayerRespawnEvent(
            bob,
            new Location(frontier, 4094, Y, 4846),
            true,
            false,
            false,
            PlayerRespawnEvent.RespawnReason.DEATH);

    call(event);

    assertThat(bob.isOnline()).isTrue();
    assertThat(event.getRespawnLocation().getWorld()).isEqualTo(world);
    assertThat(event.getRespawnLocation().getBlockX()).isEqualTo(primarySpawn.getBlockX());
    assertThat(event.getRespawnLocation().getBlockZ()).isEqualTo(primarySpawn.getBlockZ());
  }

  // 9: swings that would do nothing are stopped before they land.

  @Test
  void aSwingAtATownsAnimalIsStoppedBeforeItLands() {
    var cow = world.spawnEntity(new Location(world, 170, Y, Z), EntityType.COW);
    var zombie = world.spawnEntity(new Location(world, 170, Y, Z), EntityType.ZOMBIE);

    assertThat(call(new PrePlayerAttackEntityEvent(bob, cow, true)).isCancelled()).isTrue();
    assertThat(call(new PrePlayerAttackEntityEvent(alice, cow, true)).isCancelled()).isFalse();
    assertThat(call(new PrePlayerAttackEntityEvent(bob, zombie, true)).isCancelled()).isFalse();
  }
}
