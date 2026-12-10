package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Building next to Aegis claims the chunk on MockBukkit. Chunk (9, 10), blocks x 144..159, shares
 * an edge with Aegis's chunk (10, 10); the shipped config asks for 8 solid blocks.
 */
final class AutoClaimFlowsTest extends AegisServer {

  private static final int BUILD_X = 150;
  private static final String CLAIMED = "Claimed this chunk for Aegis as you built.";

  private void run(PlayerMock player, String command) {
    assertThat(server.dispatchCommand(player, command)).isTrue();
  }

  /** {@code player} places {@code count} stone blocks in a column in chunk (9, 10). */
  private void build(PlayerMock player, int count) {
    for (var i = 0; i < count; i++) {
      var placed = block(BUILD_X, Y + i, Z);
      placed.setType(Material.STONE);
      call(
          new BlockPlaceEvent(
              placed,
              placed.getState(),
              block(BUILD_X, Y + i - 1, Z),
              new ItemStack(Material.STONE),
              player,
              true,
              EquipmentSlot.HAND));
    }
  }

  private java.util.List<String> describeBuildChunk(PlayerMock player) throws InterruptedException {
    player.teleport(new Location(world, BUILD_X, Y, Z));
    run(player, "claim info");
    return awaitLine(player, "This ");
  }

  @Test
  void buildingNextToTheTownClaimsTheChunk() throws InterruptedException {
    build(alice, 8);

    awaitLine(alice, CLAIMED);
    assertThat(describeBuildChunk(alice))
        .anyMatch(line ->
            line.contains("This chunk belongs to Aegis.") && line.contains("Auto-claim is on."));
  }

  @Test
  void fewerBlocksClaimNothing() throws InterruptedException {
    build(alice, 7);

    assertThat(describeBuildChunk(alice))
        .noneMatch(line -> line.contains(CLAIMED))
        .anyMatch(line -> line.contains("This is wilderness"));
  }

  @Test
  void turningItOffStopsIt() throws InterruptedException {
    run(alice, "claim auto off");
    awaitLine(alice, "Auto-claim is now off for Aegis.");
    run(alice, "claim auto");
    awaitLine(alice, "Auto-claim is off for Aegis.");

    build(alice, 8);

    assertThat(describeBuildChunk(alice))
        .noneMatch(line -> line.contains(CLAIMED))
        .anyMatch(line -> line.contains("This is wilderness"));
    run(alice, "town info");
    awaitLine(alice, "Auto-claim is off.");
  }

  @Test
  void aPlainMemberNeitherClaimsNorTogglesAndHearsNothingWhileBuilding()
      throws InterruptedException {
    run(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    run(bob, "town accept Aegis");
    awaitLine(bob, "You joined Aegis.");

    run(bob, "claim auto off");
    awaitLine(bob, "Only a town's owner or assistants manage its land; you are a member.");

    build(bob, 8);

    assertThat(describeBuildChunk(bob))
        .noneMatch(line -> line.contains("not claimed automatically"))
        .anyMatch(line -> line.contains("This is wilderness"));
  }
}
