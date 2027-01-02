package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Capsule;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.TraversalCosts;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import org.jspecify.annotations.Nullable;

/**
 * Works out which cells a body sets out from, given only where its feet are. A body's feet may
 * overlap four columns; it is often over the edge of one cell and held up by the next.
 */
final class Starts {
  // A stair's lower half, or a bob in the water, and a body is still where its cell says.
  private static final double NEAR = 0.6;

  // How far from level with the top of a block feet resting on it may be.
  private static final double ON_TOP = 0.05;

  private static final double FENCE_TOP = 1.5;

  /** Takes each cell, and the step to it from where the body is: none if it is already there. */
  interface Sink {
    void start(BlockPos cell, @Nullable Hop hop, double ticks);
  }

  private final Footing footing;
  private final Sink sink;
  private Vec3 feet = Vec3.ZERO;
  private BlockPos base = new BlockPos(0, 0, 0);

  Starts(Footing footing, Sink sink) {
    this.footing = footing;
    this.sink = sink;
  }

  static BlockPos base(Vec3 feet) {
    return BlockPos.of(feet.plus(0, 0.001, 0));
  }

  void find(Vec3 body) {
    feet = body;
    base = base(body);
    if (!(settled() || onAnEdge() || afloat() || perched() || falling())) buried();
  }

  private boolean node(BlockPos cell) {
    return footing.node(cell.x(), cell.y(), cell.z());
  }

  private boolean passable(BlockPos cell) {
    return footing.passable(cell.x(), cell.y(), cell.z());
  }

  /** In a cell it can stop in. */
  private boolean settled() {
    var here = footing.at(base.x(), base.y(), base.z());
    if (node(base) && (CellCode.swims(here) || CellCode.climbs(here))) {
      sink.start(base, null, 0);
      return true;
    }
    var cell = standing(base);
    if (cell == null) return false;
    sink.start(cell, null, 0);
    return true;
  }

  /** The cell of a column whose footing is level with the body's feet. */
  private @Nullable BlockPos standing(BlockPos column) {
    for (var up = 1; up >= -1; up--) {
      var cell = column.offset(0, up, 0);
      if (node(cell) && Math.abs(level(cell) - feet.y()) <= NEAR) return cell;
    }
    return null;
  }

  private double level(BlockPos cell) {
    return cell.y() + 0.5 * footing.halfOffset(cell.x(), cell.y(), cell.z());
  }

  /** Over nothing, but with the side of its feet on the next block. */
  private boolean onAnEdge() {
    var found = false;
    for (var column : columns()) {
      var cell = standing(column);
      if (cell == null || cutOff(column)) continue;
      sink.start(cell, Hop.WALK, feet.horizontalDistance(cell.feet()) / MovementMotor.WALK_SPEED);
      found = true;
    }
    return found;
  }

  /**
   * Whether a wall fills the corner between the body and a column diagonal to its own. Its feet may
   * be held up there, but it cannot walk over: what it can do is drop off.
   */
  private boolean cutOff(BlockPos column) {
    return column.x() != base.x()
        && column.z() != base.z()
        && (walled(new BlockPos(column.x(), base.y(), base.z()))
            || walled(new BlockPos(base.x(), base.y(), column.z())));
  }

  private boolean walled(BlockPos column) {
    return standing(column) == null && !(passable(column) && passable(column.up()));
  }

  private BlockPos[] columns() {
    var lowX = (int) Math.floor(feet.x() - Capsule.REACH);
    var highX = (int) Math.floor(feet.x() + Capsule.REACH);
    var lowZ = (int) Math.floor(feet.z() - Capsule.REACH);
    var highZ = (int) Math.floor(feet.z() + Capsule.REACH);
    var columns = new BlockPos[(highX - lowX + 1) * (highZ - lowZ + 1)];
    var count = 0;
    for (var x = lowX; x <= highX; x++)
      for (var z = lowZ; z <= highZ; z++) columns[count++] = new BlockPos(x, base.y(), z);
    return columns;
  }

  /** Under water, between two heights a swimmer stops at. */
  private boolean afloat() {
    if (!footing.floats(base.x(), base.y(), base.z())) return false;
    for (var way = -1; way <= 1; way += 2) {
      var stop = footing.nextStop(base.x(), base.y(), base.z(), way);
      if (stop == Footing.NONE) continue;
      var cell = new BlockPos(base.x(), stop, base.z());
      sink.start(cell, Hop.SWIM, TraversalCosts.swim(base, cell));
    }
    return true;
  }

  /**
   * On top of something nobody would plan to stand on, such as a fence. Beside it is not enough: a
   * body falling past a pane is over the edge of it all the way down.
   */
  private boolean perched() {
    if (!passable(base)) return false;
    for (var column : columns()) {
      if (holdsUp(column)) {
        sink.start(base, null, 0);
        return true;
      }
    }
    return false;
  }

  /** Whether the feet are on the top of a column: not on a block with another on it. */
  private boolean holdsUp(BlockPos column) {
    var fence = top(column, 0.51);
    if (CellCode.is(fence, BlockShape.FENCE)) return topped(FENCE_TOP);
    var under = top(column, 0.01);
    return bears(under) && (!thin(under) || (CellCode.is(under, BlockShape.PANE) && topped(1)));
  }

  /** The block so far below the feet, or {@link CellCode#OUTSIDE} if there is one on it. */
  private int top(BlockPos column, double below) {
    var y = (int) Math.floor(feet.y() - below);
    return footing.passable(column.x(), y + 1, column.z())
        ? footing.at(column.x(), y, column.z())
        : CellCode.OUTSIDE;
  }

  /** Whether a block fills so little of its cell that a body fits beside it in the same column. */
  private static boolean thin(int code) {
    return CellCode.is(code, BlockShape.PANE) || CellCode.is(code, BlockShape.FENCE);
  }

  /** Whether the feet are where the top of a block {@code tall} is. */
  private boolean topped(double tall) {
    var above = feet.y() - tall;
    return Math.abs(above - Math.rint(above)) <= ON_TOP;
  }

  private static boolean bears(int code) {
    return CellCode.blocks(code)
        && code != CellCode.OUTSIDE
        && !CellCode.is(code, BlockShape.HAZARD);
  }

  /** In the air: whichever column under its feet stops it first is where it lands. */
  private boolean falling() {
    if (!passable(base)) return false;
    var columns = columns();
    for (var depth = 1; anyPassable(columns); depth++) {
      var landed = false;
      for (var i = 0; i < columns.length; i++) {
        landed |= passable(columns[i]) && lands(columns[i], depth);
        columns[i] = columns[i].down();
      }
      if (landed) return true;
    }
    return false;
  }

  private boolean anyPassable(BlockPos[] cells) {
    for (var cell : cells) if (passable(cell)) return true;
    return false;
  }

  /** Whether a body falling out of a cell comes to rest: below it, or in it on a fence or such. */
  private boolean lands(BlockPos cell, int depth) {
    var below = cell.down();
    var rests = node(below);
    if (!rests && !bears(footing.at(below.x(), below.y(), below.z()))) return false;
    sink.start(rests ? below : cell, Hop.DROP, TraversalCosts.drop(depth));
    return true;
  }

  /** In a block: out to the side if there is room, and failing that only digging helps. */
  private void buried() {
    sink.start(base, null, 0);
    for (var dy = 1; dy >= -1; dy--)
      for (var dx = -1; dx <= 1; dx++)
        for (var dz = -1; dz <= 1; dz++) {
          var cell = base.offset(dx, dy, dz);
          if (node(cell))
            sink.start(cell, Hop.WALK, feet.distance(cell.feet()) / MovementMotor.WALK_SPEED);
        }
  }
}
