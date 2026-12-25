package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;

/** Alice's machines in the wilderness, where a new lock keeps redstone off. */
final class RedstoneLockListenerTest extends AegisServer {

  private static final String STOPPED = "Redstone did not run your dispenser at world ";

  private Block machine(int x) {
    var block = block(x, Y, Z);
    block.setType(Material.DISPENSER);
    call(
        new BlockPlaceEvent(
            block,
            block.getState(),
            block.getRelative(BlockFace.DOWN),
            new ItemStack(Material.DISPENSER),
            alice,
            true,
            EquipmentSlot.HAND));
    tick();
    return block;
  }

  private boolean fires(Block machine) {
    return !call(new BlockDispenseEvent(machine, new ItemStack(Material.DIAMOND), new Vector()))
        .isCancelled();
  }

  @Test
  void anOwnerIsToldOnceWhyRedstoneDidNotRunTheirMachines() {
    var first = machine(40);
    var second = machine(44);
    messages(alice);
    messages(bob);

    assertThat(fires(first)).isFalse();
    assertThat(messages(alice))
        .singleElement()
        .asString()
        .contains(STOPPED + "40 " + Y + " " + Z)
        .contains("look at the dispenser and use /lock redstone on");

    assertThat(fires(first)).isFalse();
    assertThat(fires(second)).isFalse();
    assertThat(messages(alice)).isEmpty();
    assertThat(messages(bob)).isEmpty();
  }
}
