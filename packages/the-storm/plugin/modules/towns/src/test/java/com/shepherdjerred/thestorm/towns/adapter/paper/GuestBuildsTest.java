package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.bukkit.Material;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * A guest builder breaks only the blocks they placed, and only while those blocks are still there.
 */
final class GuestBuildsTest extends AegisServer {

  private void grant() throws InterruptedException {
    assertThat(server.dispatchCommand(alice, "town guest Bob 30m")).isTrue();
    awaitLine(alice, "Bob can build in Aegis");
  }

  private void place(PlayerMock player, int x, Material type) {
    var placed = block(x, Y, Z);
    var replaced = placed.getState();
    placed.setType(type);
    call(
        new BlockPlaceEvent(
            placed,
            replaced,
            block(x, Y - 1, Z),
            new ItemStack(type),
            player,
            true,
            EquipmentSlot.HAND));
  }

  @Test
  void aGuestBreaksTheirOwnBlockButNotATownBlock() throws InterruptedException {
    grant();
    block(CLAIM_X + 2, Y, Z).setType(Material.STONE);
    place(bob, CLAIM_X + 3, Material.COBBLESTONE);

    assertThat(breakAllowed(bob, block(CLAIM_X + 2, Y, Z))).as("the town's block").isFalse();
    assertThat(breakAllowed(bob, block(CLAIM_X + 3, Y, Z))).as("their own block").isTrue();
  }

  @Test
  void anExplodedGuestBlockLeavesNoRightOverWhatIsBuiltThereNext() throws InterruptedException {
    grant();
    place(bob, CLAIM_X + 3, Material.COBBLESTONE);
    var spot = block(CLAIM_X + 3, Y, Z);
    call(
        new BlockExplodeEvent(
            spot,
            spot.getState(),
            new java.util.ArrayList<>(List.of(spot)),
            1f,
            org.bukkit.ExplosionResult.DESTROY));

    spot.setType(Material.OAK_PLANKS);
    place(alice, CLAIM_X + 3, Material.OAK_PLANKS);

    assertThat(breakAllowed(bob, spot)).as("a member's block at the same spot").isFalse();
  }

  @Test
  void aMemberPlacingTheSameMaterialClearsAStaleGuestMark() throws InterruptedException {
    grant();
    place(bob, CLAIM_X + 3, Material.TORCH);
    // Its support went, so it dropped without any event naming the torch.
    block(CLAIM_X + 3, Y, Z).setType(Material.AIR);

    place(alice, CLAIM_X + 3, Material.TORCH);

    assertThat(breakAllowed(bob, block(CLAIM_X + 3, Y, Z))).isFalse();
  }

  @Test
  void aMarkOnlyCoversTheMaterialTheGuestPlaced() throws InterruptedException {
    grant();
    place(bob, CLAIM_X + 3, Material.COBBLESTONE);

    block(CLAIM_X + 3, Y, Z).setType(Material.DIAMOND_BLOCK);

    assertThat(breakAllowed(bob, block(CLAIM_X + 3, Y, Z))).isFalse();
  }

  @Test
  void aTownDenialNamesTheGuestPass() throws InterruptedException {
    grant();
    block(CLAIM_X + 2, Y, Z).setType(Material.STONE);

    assertThat(breakAllowed(bob, block(CLAIM_X + 2, Y, Z))).isFalse();

    awaitLine(bob, "You're a guest in Aegis");
  }
}
