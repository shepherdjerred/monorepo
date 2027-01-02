package com.shepherdjerred.thestorm.sndbots.domain.work;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;

/**
 * What one body can dig and build, for whoever plans its way. It never changes, and any thread may
 * ask it.
 *
 * @param ground the blocks as its tools find them
 * @param crew where everybody was
 * @param self whose it is
 * @param blocks how many it had left to place
 */
public record Craft(Ground ground, Crew crew, Self self, int blocks) implements BlockWork {

  /** A body and its side. */
  public record Self(CombatantId id, String side) {}

  /** The blocks as one set of tools finds them. Any thread may ask. */
  public interface Ground {

    /** Ticks to break the block in a cell, or {@link BlockWork#UNBREAKABLE}. */
    int breakTicks(BlockPos cell);

    /** Whether it drops when what is under it goes. */
    boolean falls(BlockPos cell);

    /** Whether what is in a cell gives way to a block put there. */
    boolean yields(BlockPos cell);
  }

  @Override
  public int breakTicks(int x, int y, int z) {
    return ground.breakTicks(new BlockPos(x, y, z));
  }

  @Override
  public boolean falls(int x, int y, int z) {
    return ground.falls(new BlockPos(x, y, z));
  }

  @Override
  public int placeTicks() {
    return Handiwork.PLACE_TICKS;
  }

  @Override
  public boolean mayBreak(int x, int y, int z) {
    return !crew.bears(new BlockPos(x, y, z), self.id(), self.side());
  }

  @Override
  public boolean mayPlace(int x, int y, int z) {
    var cell = new BlockPos(x, y, z);
    return ground.yields(cell) && !crew.fills(cell, self.id());
  }
}
