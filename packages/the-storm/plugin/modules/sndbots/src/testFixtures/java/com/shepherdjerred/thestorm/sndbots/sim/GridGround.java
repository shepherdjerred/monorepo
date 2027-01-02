package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.StairQuarters;

/** The ground as its blocks are at this moment, so a crater is a hole as soon as it is dug. */
record GridGround(BlockGrid blocks) implements SimGround {

  @Override
  public double top(BlockPos block, Vec3 feet) {
    var top = Double.NEGATIVE_INFINITY;
    for (var box : BlockBoxes.of(blocks.at(block))) {
      if (meets(feet.x() - block.x(), box.min().x(), box.max().x())
          && meets(feet.z() - block.z(), box.min().z(), box.max().z())) {
        top = Math.max(top, box.max().y());
      }
    }
    return block.y() + top;
  }

  private static boolean meets(double middle, double low, double high) {
    return middle + SimPhysics.RADIUS > low && middle - SimPhysics.RADIUS < high;
  }

  @Override
  public boolean outside(BlockPos block) {
    var bounds = blocks.bounds();
    return block.y() >= bounds.origin().y() && !bounds.contains(block);
  }

  @Override
  public boolean water(BlockPos block) {
    return blocks.shape(block).swim();
  }

  @Override
  public boolean climbable(BlockPos block) {
    return blocks.shape(block).climbable();
  }

  /** Whether {@code ahead} has a stair that is half a block high on the side it is entered from. */
  @Override
  public boolean stairAhead(Vec3 feet, BlockPos ahead) {
    var here = BlockPos.of(feet);
    var stair = blocks.at(new BlockPos(ahead.x(), here.y(), ahead.z()));
    if (stair.shape() != BlockShape.STAIRS) return false;
    var entered = StairQuarters.entered(ahead.x() - here.x(), ahead.z() - here.z());
    return entered != 0 && (stair.halfSteps() & entered) == entered;
  }

  /** Whole blocks, as the server counts them: a part of one does no harm. */
  @Override
  public double fell(double distance) {
    return Math.floor(distance + 1e-6);
  }

  @Override
  public int bottom() {
    return blocks.bounds().origin().y();
  }
}
