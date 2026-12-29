package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;

final class HomeBorderTest extends AegisServer {
  @Test
  void personalizingOneChunkClosesBothDirectionsInsideOneTown() throws InterruptedException {
    var left = block(175, Y, Z);
    var right = block(176, Y, Z);
    assertThat(call(new BlockFromToEvent(left, right)).isCancelled()).isFalse();
    assertThat(server.dispatchCommand(alice, "claim personal")).isTrue();
    awaitLine(alice, "Chunk 11, 10 is yours.");
    assertThat(call(new BlockFromToEvent(left, right)).isCancelled()).isTrue();
    assertThat(call(new BlockFromToEvent(right, left)).isCancelled()).isTrue();
    assertThat(
            call(new BlockPistonExtendEvent(block(174, Y, Z), List.of(left), BlockFace.EAST))
                .isCancelled())
        .isTrue();
    var hopper = container(175);
    var chest = container(176);
    var stack = ItemStack.of(Material.EMERALD);
    assertThat(call(new InventoryMoveItemEvent(chest, stack, hopper, false)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(hopper, stack, chest, true)).isCancelled()).isTrue();
  }
}
