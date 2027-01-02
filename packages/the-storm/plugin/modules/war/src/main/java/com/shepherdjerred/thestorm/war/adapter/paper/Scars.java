package com.shepherdjerred.thestorm.war.adapter.paper;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;

/**
 * What a battle's ground looked like before it was damaged, so the next one starts on the town its
 * automatons were mapped for. A block's neighbours are remembered with it: doors, torches and beds
 * go when what they lean on does.
 */
final class Scars {

  private static final List<BlockFace> TOUCHING =
      List.of(
          BlockFace.UP,
          BlockFace.DOWN,
          BlockFace.NORTH,
          BlockFace.EAST,
          BlockFace.SOUTH,
          BlockFace.WEST);

  private final Map<Block, BlockData> before = new LinkedHashMap<>();

  void remember(Block block) {
    for (var x = -1; x <= 1; x++) {
      for (var y = -1; y <= 2; y++) {
        for (var z = -1; z <= 1; z++) {
          var near = block.getRelative(x, y, z);
          before.computeIfAbsent(near, Block::getBlockData);
        }
      }
    }
  }

  /**
   * Remembers a blast's blocks and what is right beside each. A big blast takes thousands, mostly
   * in one another's way, so this looks at no more than it must.
   */
  void remember(List<Block> blocks) {
    for (var block : blocks) {
      before.computeIfAbsent(block, Block::getBlockData);
      for (var face : TOUCHING) {
        before.computeIfAbsent(block.getRelative(face), Block::getBlockData);
      }
      // The upper half of a door standing on it.
      before.computeIfAbsent(block.getRelative(BlockFace.UP, 2), Block::getBlockData);
    }
  }

  void remember(Block changed, BlockData original) {
    before.putIfAbsent(changed, original);
    remember(changed);
  }

  void heal() {
    before.forEach((block, data) -> {
      if (!block.getBlockData().equals(data)) block.setBlockData(data, false);
    });
    before.clear();
  }
}
