package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;

/** The ground as a baked map has it, which never changes. */
record NavGround(NavArtifact nav) implements SimGround {

  /** The graph retains actual bottom-slab support heights despite the coarse movement bitset. */
  @Override
  public double top(BlockPos block, Vec3 feet) {
    if (!nav.grid().bounds().contains(block) || !nav.grid().blocksMovement(block))
      return Double.NEGATIVE_INFINITY;
    var above = block.up();
    var node = nav.graph().nodeAt(above);
    return node.isPresent()
        ? Math.min(above.y(), nav.graph().feet(node.getAsInt()).y())
        : above.y();
  }

  @Override
  public boolean outside(BlockPos block) {
    var bounds = nav.grid().bounds();
    return block.y() >= bounds.origin().y() && !bounds.contains(block);
  }

  @Override
  public boolean water(BlockPos block) {
    return nav.graph().water().contains(block);
  }

  @Override
  public boolean climbable(BlockPos block) {
    var node = nav.graph().nodeAt(block);
    return node.isPresent() && nav.graph().climbable(node.getAsInt());
  }

  /** Whether the graph walks the body's node up a full block into {@code ahead}. */
  @Override
  public boolean stairAhead(Vec3 feet, BlockPos ahead) {
    var graph = nav.graph();
    var node = graph.nodeAt(BlockPos.of(feet));
    if (node.isEmpty()) return false;
    var from = node.getAsInt();
    for (var edge = graph.edgeStart(from); edge < graph.edgeEnd(from); edge++) {
      var target = graph.edgeTarget(edge);
      var cell = graph.cell(target);
      if (graph.edgeHop(edge) == Hop.WALK
          && cell.x() == ahead.x()
          && cell.z() == ahead.z()
          && graph.feet(target).y() - feet.y() > SimPhysics.STEP_HEIGHT) return true;
    }
    return false;
  }

  @Override
  public int bottom() {
    return nav.graph().bounds().origin().y();
  }
}
