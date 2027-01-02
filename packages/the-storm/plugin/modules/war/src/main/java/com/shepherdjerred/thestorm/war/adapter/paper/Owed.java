package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Comparison;
import com.shepherdjerred.thestorm.war.domain.Tile;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Predicate;
import org.bukkit.ChunkSnapshot;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.BlockData;
import org.jspecify.annotations.Nullable;

/**
 * What blocks that would not stay put back once were. The next war's copy of the ground has these
 * in place of what it finds there, so that a town never takes damage for its own.
 */
final class Owed {

  private static final int SECTION = 16;

  private record At(int x, int y, int z) {}

  /**
   * @param contents what the block held, if it held anything
   */
  private record Debt(BlockData block, @Nullable BlockState contents) {}

  private final Map<At, Debt> debts = new HashMap<>();

  void add(Comparison.Change<BlockData> change, @Nullable BlockState contents) {
    debts.put(new At(change.x(), change.y(), change.z()), new Debt(change.before(), contents));
  }

  /** The blocks {@code within} are as they were. */
  void settle(World world, Predicate<Block> within) {
    debts.keySet().removeIf(at -> within.test(block(world, at)));
  }

  private static Block block(World world, At at) {
    return world.getBlockAt(at.x(), at.y(), at.z());
  }

  /** Corrects {@code contents}, read from the world {@code within} some ground. */
  void correct(World world, Predicate<Block> within, Map<Block, BlockState> contents) {
    debts.forEach((at, debt) -> {
      var block = block(world, at);
      if (!within.test(block)) return;
      if (debt.contents() == null) contents.remove(block);
      else contents.put(block, debt.contents());
    });
  }

  /** The chunk {@code tile} as it ought to be, by a {@code copy} of it from {@code floor} up. */
  Comparison.Blocks<BlockData> over(Tile tile, ChunkSnapshot copy, int floor) {
    var here = new HashMap<At, BlockData>();
    debts.forEach((at, debt) -> {
      if (Tile.at(at.x(), at.z()).equals(tile)) {
        here.put(
            new At(at.x() - tile.minBlockX(), at.y(), at.z() - tile.minBlockZ()), debt.block());
      }
    });
    var found = blocks(copy);
    if (here.isEmpty()) return found;
    return new Comparison.Blocks<>() {
      @Override
      public boolean empty(int section) {
        return found.empty(section)
            && here.keySet().stream().noneMatch(at -> (at.y() - floor) / SECTION == section);
      }

      @Override
      public BlockData at(int x, int y, int z) {
        var owed = here.get(new At(x, y, z));
        return owed == null ? found.at(x, y, z) : owed;
      }
    };
  }

  static Comparison.Blocks<BlockData> blocks(ChunkSnapshot chunk) {
    return new Comparison.Blocks<>() {
      @Override
      public boolean empty(int section) {
        return chunk.isSectionEmpty(section);
      }

      @Override
      public BlockData at(int x, int y, int z) {
        return chunk.getBlockData(x, y, z);
      }
    };
  }
}
