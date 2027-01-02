package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.CombatFootwork;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;

/** Whether a fighter can simply walk straight at the enemy it sees. */
final class MeleeApproach {
  private MeleeApproach() {}

  /**
   * Sight through glass or over a low wall does not establish a level walking approach, nor does a
   * first step the reflex's footwork refuses: a fighter in a doorway with its enemy off to the side
   * clips the frame stepping straight at it, and stood there for good.
   */
  static boolean needsRoute(TacticsContext context, CombatantView self, Vec3 to) {
    var ground = context.ground();
    var from = self.pos();
    return Math.abs(from.y() - to.y()) > 0.5
        || !CombatFootwork.safe(ground, self, to.minus(from))
        || !continuousFloor(context, from, to)
        || ground
            .raycast(from.plus(0, 0.1, 0), to.plus(0, 0.1, 0), VoxelGrid.Layer.MOVEMENT)
            .isPresent()
        || ground
            .raycast(from.plus(0, 1.7, 0), to.plus(0, 1.7, 0), VoxelGrid.Layer.MOVEMENT)
            .isPresent();
  }

  private static boolean continuousFloor(TacticsContext context, Vec3 from, Vec3 to) {
    var count = Math.max(1, (int) Math.ceil(from.horizontalDistance(to) / 0.25));
    for (var index = 0; index <= count; index++) {
      if (!floor(context, BlockPos.of(from.lerp(to, (double) index / count)))) return false;
    }
    return true;
  }

  /** Whether a body can stand with its feet in {@code cell}, which a crater may have changed. */
  private static boolean floor(TacticsContext context, BlockPos cell) {
    var ground = context.ground();
    return ground instanceof VoxelGrid
        ? context.nav().graph().nodeAt(cell).isPresent()
        : !ground.blocksMovement(cell) && ground.blocksMovement(cell.down());
  }
}
