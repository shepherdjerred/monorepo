package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Standing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.Bank;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.Set;

/**
 * What the last check before a step sees of the blocks as they are now: the sim's counterpart of
 * the Paper adapter's MovementTerrain, which asks the same questions of a live world.
 */
final class GridTerrain implements MovementSafety.Terrain {

  private static final double EPSILON = 0.001;
  private static final double FOOTPRINT = 0.29;
  private static final double CORNER = 0.25;
  private static final double STEP_DOWN = 1.1;
  private static final double VOID = 64;

  private final BlockGrid blocks;
  private final Set<BlockPos> lodged;

  /** The terrain around a body at {@code at}, whom blocks it is already inside do not stop. */
  GridTerrain(BlockGrid blocks, Vec3 at) {
    this.blocks = blocks;
    this.lodged = Set.copyOf(overlapping(at));
  }

  /** Whether a block holds a body up, by the rule the server's battles have. */
  static boolean stands(BlockGrid blocks, Vec3 feet) {
    return Standing.on(feet, cell -> BlockBoxes.of(blocks.at(cell)));
  }

  @Override
  public boolean clear(Vec3 feet) {
    return inside(feet) && lodged.containsAll(overlapping(feet));
  }

  /** The blocks a body at {@code feet} is partly inside. */
  private List<BlockPos> overlapping(Vec3 feet) {
    var found = new ArrayList<BlockPos>();
    var body = body(feet);
    // From the cell below, for a fence reaches up out of its own.
    for (var cell : cells(body, 1)) {
      for (var box : BlockBoxes.of(blocks.at(cell))) {
        if (overlap(box, cell, body)) {
          found.add(cell);
          break;
        }
      }
    }
    return found;
  }

  private static AABB body(Vec3 feet) {
    var body = AABB.playerAt(feet, false);
    return new AABB(body.min().plus(0, EPSILON, 0), body.max().plus(0, -EPSILON, 0));
  }

  private static boolean overlap(AABB box, BlockPos cell, AABB body) {
    return body.max().x() > cell.x() + box.min().x()
        && body.min().x() < cell.x() + box.max().x()
        && body.max().y() > cell.y() + box.min().y()
        && body.min().y() < cell.y() + box.max().y()
        && body.max().z() > cell.z() + box.min().z()
        && body.min().z() < cell.z() + box.max().z();
  }

  private static List<BlockPos> cells(AABB body, int below) {
    var cells = new ArrayList<BlockPos>();
    for (var x = floor(body.min().x()); x < body.max().x(); x++) {
      for (var y = floor(body.min().y()) - below; y < body.max().y(); y++) {
        for (var z = floor(body.min().z()); z < body.max().z(); z++) {
          cells.add(new BlockPos(x, y, z));
        }
      }
    }
    return cells;
  }

  private static int floor(double coordinate) {
    return (int) Math.floor(coordinate);
  }

  @Override
  public boolean hazardous(Vec3 feet) {
    var body = AABB.playerAt(feet, false);
    var reach = new AABB(body.min().plus(0, -0.1, 0), body.max().plus(0, 0.1, 0));
    return cells(reach, 0).stream().anyMatch(cell -> hazard(blocks.shape(cell)));
  }

  private static boolean hazard(BlockShape shape) {
    return shape == BlockShape.HAZARD || shape == BlockShape.SOLID_HAZARD;
  }

  @Override
  public boolean inside(Vec3 feet) {
    var body = AABB.playerAt(feet, false);
    return blocks.bounds().contains(BlockPos.of(body.min().plus(EPSILON, EPSILON, EPSILON)))
        && blocks.bounds().contains(BlockPos.of(body.max().plus(-EPSILON, -EPSILON, -EPSILON)));
  }

  @Override
  public boolean supported(Vec3 feet, double drop) {
    var shape = blocks.shape(BlockPos.of(feet));
    if (shape.swim() || shape.climbable()) return true;
    return (supportAt(feet.plus(-CORNER, 0, -CORNER), drop, true)
            && supportAt(feet.plus(CORNER, 0, CORNER), drop, true))
        || (supportAt(feet.plus(-CORNER, 0, CORNER), drop, true)
            && supportAt(feet.plus(CORNER, 0, -CORNER), drop, true));
  }

  @Override
  public boolean footing(Vec3 feet, double drop) {
    return supportAt(feet, drop, true)
        || corners(feet, CORNER).stream().anyMatch(corner -> supportAt(corner, drop, true));
  }

  @Override
  public boolean grounded(Vec3 feet) {
    return stands(blocks, feet)
        || corners(feet, FOOTPRINT).stream().anyMatch(corner -> supportAt(corner, EPSILON, false));
  }

  private static List<Vec3> corners(Vec3 feet, double reach) {
    return List.of(
        feet.plus(-reach, 0, -reach),
        feet.plus(-reach, 0, reach),
        feet.plus(reach, 0, -reach),
        feet.plus(reach, 0, reach));
  }

  private boolean supportAt(Vec3 point, double drop, boolean allowWater) {
    var bottom = floor(point.y() - drop);
    for (var y = floor(point.y() - EPSILON); y >= bottom; y--) {
      var cell = new BlockPos(floor(point.x()), y, floor(point.z()));
      var shape = blocks.shape(cell);
      if (shape.swim()) return allowWater;
      var surface = hazard(shape) ? OptionalDouble.empty() : topUnder(cell, point);
      if (surface.isPresent()) {
        return surface.getAsDouble() <= point.y() + EPSILON
            && surface.getAsDouble() >= point.y() - drop;
      }
    }
    // A fence reaches up out of its own cell.
    var tall = topUnder(new BlockPos(floor(point.x()), bottom - 1, floor(point.z())), point);
    return tall.isPresent()
        && tall.getAsDouble() > bottom
        && tall.getAsDouble() <= point.y() + EPSILON
        && tall.getAsDouble() >= point.y() - drop;
  }

  /** The top of what is in {@code cell} right under {@code point}. */
  private OptionalDouble topUnder(BlockPos cell, Vec3 point) {
    return BlockBoxes.of(blocks.at(cell)).stream()
        .filter(box ->
            point.x() >= cell.x() + box.min().x()
                && point.x() < cell.x() + box.max().x()
                && point.z() >= cell.z() + box.min().z()
                && point.z() < cell.z() + box.max().z())
        .mapToDouble(box -> cell.y() + box.max().y())
        .max();
  }

  @Override
  public boolean submerged(Vec3 feet) {
    return water(feet) || water(feet.plus(0, -0.1, 0)) || water(feet.plus(0, 1.62, 0));
  }

  private boolean water(Vec3 point) {
    return blocks.shape(BlockPos.of(point)).swim();
  }

  @Override
  public boolean climbable(Vec3 feet) {
    return blocks.shape(BlockPos.of(feet)).climbable()
        || blocks.shape(BlockPos.of(feet.plus(0, 1, 0))).climbable();
  }

  /** What a body moving to {@code feet} lands in. */
  Waypoint.Landing landing(Vec3 feet) {
    if (water(feet)) return Waypoint.Landing.WATER;
    return climbable(feet) ? Waypoint.Landing.CLIMB : Waypoint.Landing.GROUND;
  }

  /** Where a body moving to {@code feet} comes down: a floor within a step, or the one below. */
  Vec3 contact(Vec3 feet) {
    if (landing(feet) != Waypoint.Landing.GROUND) return feet;
    var step = Double.POSITIVE_INFINITY;
    var fall = Double.NEGATIVE_INFINITY;
    var points = new ArrayList<>(corners(feet, CORNER));
    points.addAll(corners(feet, FOOTPRINT));
    points.add(feet);
    for (var point : points) {
      var floor = floorUnder(point);
      if (floor.isEmpty()) continue;
      if (floor.getAsDouble() >= feet.y() - STEP_DOWN) step = Math.min(step, floor.getAsDouble());
      fall = Math.max(fall, floor.getAsDouble());
    }
    if (step != Double.POSITIVE_INFINITY) return feet.withY(Math.min(feet.y(), step));
    var bottom = blocks.bounds().origin().y() - VOID;
    return feet.withY(fall == Double.NEGATIVE_INFINITY ? bottom : fall);
  }

  private OptionalDouble floorUnder(Vec3 feet) {
    for (var y = floor(feet.y() - EPSILON); y >= blocks.bounds().origin().y(); y--) {
      var cell = new BlockPos(floor(feet.x()), y, floor(feet.z()));
      var shape = blocks.shape(cell);
      if (shape.swim()) return OptionalDouble.of(Math.min(feet.y(), y + 1.0));
      var surface = hazard(shape) ? OptionalDouble.empty() : topUnder(cell, feet);
      if (surface.isPresent()) {
        return OptionalDouble.of(Math.min(feet.y(), surface.getAsDouble()));
      }
    }
    return OptionalDouble.empty();
  }

  /** A dry bank close by on the way to {@code target}, for a body in the water. */
  Optional<Vec3> bankExit(Vec3 from, Vec3 target) {
    return Bank.towards(
        from,
        target,
        bank ->
            clear(bank)
                && !hazardous(bank)
                && corners(bank, CORNER).stream()
                    .allMatch(corner -> supportAt(corner, 0.1, false)));
  }

  /** How high the water stands over {@code feet}. */
  double waterSurface(Vec3 feet) {
    var cell = BlockPos.of(feet);
    if (!blocks.shape(cell).swim()) cell = cell.down();
    for (var n = 0; n < 8 && blocks.shape(cell.up()).swim(); n++) cell = cell.up();
    return cell.y() + 1.0;
  }
}
