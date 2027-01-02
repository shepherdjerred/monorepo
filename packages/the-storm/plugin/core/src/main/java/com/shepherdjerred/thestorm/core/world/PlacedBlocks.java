package com.shepherdjerred.thestorm.core.world;

import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.persistence.PersistentDataType;

/**
 * Remembers which blocks a player placed, in the chunk's persistent data, so a block that gives a
 * reward when the world made it cannot be picked up, placed and broken again for another. The chunk
 * saves the set with the world; nothing touches the database. Each caller has its own key and tells
 * it which blocks were placed or moved.
 */
public final class PlacedBlocks {

  private final NamespacedKey key;

  public PlacedBlocks(NamespacedKey key) {
    this.key = key;
  }

  public boolean isPlaced(Block block) {
    return PlacedPositions.contains(positions(block), packed(block));
  }

  public void markPlaced(Block block) {
    store(block, PlacedPositions.with(positions(block), packed(block)));
  }

  /**
   * A piston could launder a placed block into an unmarked position, so a block a piston moves
   * counts as placed. Both neighbours along the axis are marked because the retract event's
   * direction is not the direction of travel on every server version; over-marking only costs a
   * natural block its reward.
   */
  public void markMoved(Block block, BlockFace direction) {
    markPlaced(block.getRelative(direction));
    markPlaced(block.getRelative(direction.getOppositeFace()));
  }

  public void clear(Block block) {
    var positions = positions(block);
    var packed = packed(block);
    if (PlacedPositions.contains(positions, packed)) {
      store(block, PlacedPositions.without(positions, packed));
    }
  }

  private int[] positions(Block block) {
    var stored =
        block.getChunk().getPersistentDataContainer().get(key, PersistentDataType.INTEGER_ARRAY);
    return stored == null ? PlacedPositions.none() : stored;
  }

  private void store(Block block, int[] positions) {
    var container = block.getChunk().getPersistentDataContainer();
    if (positions.length == 0) {
      container.remove(key);
    } else {
      container.set(key, PersistentDataType.INTEGER_ARRAY, positions);
    }
  }

  private static int packed(Block block) {
    return PlacedPositions.pack(block.getX(), block.getY(), block.getZ());
  }
}
