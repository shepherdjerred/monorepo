package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.work.Diggable;
import java.util.UUID;

/** Ground that the bots of a {@link SimBattle} may dig up and build on. */
public interface Quarry {

  /** How bots meet it. */
  BlockGrid blocks();

  /** What is in {@code cell}. */
  Matter matter(BlockPos cell);

  /** {@code bot} broke what was in {@code cell}. */
  void dug(BlockPos cell, UUID bot);

  /** {@code bot} put a block in {@code cell}. */
  void built(BlockPos cell, UUID bot);

  /** {@code blocks}, all made of earth. */
  static Quarry earth(BlockGrid blocks) {
    return new Quarry() {
      @Override
      public BlockGrid blocks() {
        return blocks;
      }

      @Override
      public Matter matter(BlockPos cell) {
        return Diggable.breakable(blocks.shape(cell)) ? Matter.EARTH : Matter.FAST;
      }

      @Override
      public void dug(BlockPos cell, UUID bot) {
        blocks.set(cell, Block.AIR);
      }

      @Override
      public void built(BlockPos cell, UUID bot) {
        blocks.set(cell, Block.SOLID);
      }
    };
  }
}
