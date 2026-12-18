package com.shepherdjerred.thestorm.sndbots.adapter.citizens;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.Set;
import java.util.function.Predicate;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.Lightable;
import org.bukkit.util.BoundingBox;

/**
 * Reads current terrain immediately before motion, including hazards created after the map bake.
 */
final class MovementTerrain implements MovementSafety.Terrain {
  private static final double EPSILON = 0.001;
  // Just inside the body's half width, so a footprint corner never samples the next cell over.
  private static final double FOOTPRINT = 0.29;
  // How far below the world a fall into the void is forecast to land: always fatal.
  private static final double VOID = 64;
  private static final Set<Material> HAZARDS =
      Set.of(
          Material.LAVA,
          Material.FIRE,
          Material.SOUL_FIRE,
          Material.CACTUS,
          Material.MAGMA_BLOCK,
          Material.SWEET_BERRY_BUSH,
          Material.WITHER_ROSE,
          Material.POWDER_SNOW);

  private final World world;
  private final Optional<GridBounds> bounds;
  private final Predicate<BoundingBox> collisions;
  private final Body mover;
  // The blocks the body already overlaps where it stands, read on the first collision.
  private Optional<Lodging> lodging = Optional.empty();

  /**
   * The body moving.
   *
   * @param standing whether it stands on the ground now
   * @param at where it stands now, for a live body: blocks it already overlaps there do not stop it
   *     moving out of them
   */
  record Body(boolean standing, Optional<Vec3> at) {}

  /**
   * Blocks a body overlaps where it stands, and by how much.
   *
   * @param cells the blocks whose collision boxes the body overlaps
   * @param overlap the volume of the body inside them
   */
  private record Lodging(Set<BlockPos> cells, double overlap) {}

  /**
   * The terrain one body moves through.
   *
   * @param world the body's world
   * @param bounds the map's bounds, when it has a nav grid
   * @param collisions whether a box collides, judged for this body
   * @param body the body moving
   */
  MovementTerrain(
      World world, Optional<GridBounds> bounds, Predicate<BoundingBox> collisions, Body body) {
    this.world = world;
    this.bounds = bounds;
    this.collisions = collisions;
    this.mover = body;
  }

  /**
   * Whether a body at {@code feet} collides with nothing, as vanilla moves it: a block it already
   * overlaps where it stands (a kit teleport or a push left it inside a lamp post or under a slab)
   * does not stop it, so long as it goes no deeper into such blocks and meets no new one. Without
   * that, the body's own spot read as a wall and every step out of it was refused (perfect-balance:
   * bots stood inside lamp posts for up to 32 seconds).
   */
  @Override
  public boolean clear(Vec3 feet) {
    if (!inside(feet)) return false;
    var body = box(feet);
    if (!collisions.test(body)) return true;
    var lodged = lodging();
    return !lodged.cells().isEmpty() && withinLodging(body, lodged);
  }

  private Lodging lodging() {
    if (lodging.isEmpty()) {
      var cells = new HashSet<BlockPos>();
      var overlap = 0.0;
      var occupied = mover.at();
      if (occupied.isPresent() && collisions.test(box(occupied.orElseThrow()))) {
        var here = box(occupied.orElseThrow());
        for (var cell : cells(here)) {
          var inside = overlap(block(cell), here);
          if (inside > 0) {
            cells.add(cell);
            overlap += inside;
          }
        }
      }
      lodging = Optional.of(new Lodging(Set.copyOf(cells), overlap));
    }
    return lodging.orElseThrow();
  }

  /**
   * Whether {@code body} overlaps no block but those the body is lodged in, and those no more than
   * where it stands.
   */
  private boolean withinLodging(BoundingBox body, Lodging lodged) {
    var overlap = 0.0;
    for (var cell : cells(body)) {
      var inside = overlap(block(cell), body);
      if (inside <= 0) continue;
      if (!lodged.cells().contains(cell)) return false;
      overlap += inside;
    }
    return overlap <= lodged.overlap() + EPSILON * EPSILON;
  }

  /**
   * The cells whose blocks may reach into {@code body}, from the cell under it (a fence or wall
   * stands a block and a half tall).
   */
  private static List<BlockPos> cells(BoundingBox body) {
    var cells = new ArrayList<BlockPos>();
    for (var x = (int) Math.floor(body.getMinX()); x < Math.ceil(body.getMaxX()); x++) {
      for (var y = (int) Math.floor(body.getMinY()) - 1; y < Math.ceil(body.getMaxY()); y++) {
        for (var z = (int) Math.floor(body.getMinZ()); z < Math.ceil(body.getMaxZ()); z++) {
          cells.add(new BlockPos(x, y, z));
        }
      }
    }
    return cells;
  }

  /** The volume of {@code body} inside {@code block}'s collision boxes. */
  private static double overlap(Block block, BoundingBox body) {
    var volume = 0.0;
    for (var box : block.getCollisionShape().getBoundingBoxes()) {
      var x =
          Math.min(body.getMaxX(), block.getX() + box.getMaxX())
              - Math.max(body.getMinX(), block.getX() + box.getMinX());
      var y =
          Math.min(body.getMaxY(), block.getY() + box.getMaxY())
              - Math.max(body.getMinY(), block.getY() + box.getMinY());
      var z =
          Math.min(body.getMaxZ(), block.getZ() + box.getMaxZ())
              - Math.max(body.getMinZ(), block.getZ() + box.getMinZ());
      if (x > 0 && y > 0 && z > 0) volume += x * y * z;
    }
    return volume;
  }

  @Override
  public boolean hazardous(Vec3 feet) {
    var body = box(feet);
    body.expand(0, 0.1, 0);
    return any(body, MovementTerrain::hazard);
  }

  @Override
  public boolean inside(Vec3 feet) {
    var body = AABB.playerAt(feet, false);
    var min = BlockPos.of(body.min().plus(EPSILON, EPSILON, EPSILON));
    var max = BlockPos.of(body.max().plus(-EPSILON, -EPSILON, -EPSILON));
    return feet.y() >= world.getMinHeight()
        && body.max().y() <= world.getMaxHeight()
        && loaded(min)
        && loaded(max)
        && bounds.map(limit -> limit.contains(min) && limit.contains(max)).orElse(true);
  }

  @Override
  public boolean supported(Vec3 feet, double drop) {
    var cell = block(BlockPos.of(feet));
    if (water(cell) || Tag.CLIMBABLE.isTagged(cell.getType())) return true;
    var westNorth = supportAt(feet.plus(-0.25, 0, -0.25), drop, true);
    var eastSouth = supportAt(feet.plus(0.25, 0, 0.25), drop, true);
    var westSouth = supportAt(feet.plus(-0.25, 0, 0.25), drop, true);
    var eastNorth = supportAt(feet.plus(0.25, 0, -0.25), drop, true);
    // Floor under a diagonal pair of corners holds a body crossing between blocks that touch only
    // at a corner (a diagonal wall walked along its top); an edge with one side over the void
    // still does not count.
    return (westNorth && eastSouth) || (westSouth && eastNorth);
  }

  @Override
  public boolean footing(Vec3 feet, double drop) {
    if (supportAt(feet, drop, true)) return true;
    // The corners contact() measures, so a walk crossing on footing always has a contact.
    for (var dx : new double[] {-0.25, 0.25}) {
      for (var dz : new double[] {-0.25, 0.25}) {
        if (supportAt(feet.plus(dx, 0, dz), drop, true)) return true;
      }
    }
    return false;
  }

  @Override
  public boolean grounded(Vec3 feet) {
    if (mover.standing() && supportAt(feet, EPSILON, false)) return true;
    // A body whose footprint rests on a block edge is standing, though nothing is under its
    // centre: vanilla holds it up, and treating the spot as floorless refused every way off it.
    for (var dx : new double[] {-FOOTPRINT, FOOTPRINT}) {
      for (var dz : new double[] {-FOOTPRINT, FOOTPRINT}) {
        if (supportAt(feet.plus(dx, 0, dz), EPSILON, false)) return true;
      }
    }
    return false;
  }

  private boolean supportAt(Vec3 point, double drop, boolean allowWater) {
    var top = BlockPos.of(point.plus(0, -EPSILON, 0));
    var bottom = (int) Math.floor(point.y() - drop);
    for (var y = top.y(); y >= bottom; y--) {
      var floor = block(new BlockPos(top.x(), y, top.z()));
      if (water(floor)) return allowWater;
      if (!floor.isPassable() && !hazard(floor)) {
        var surface = topUnder(floor, point);
        if (surface.isEmpty()) continue;
        return surface.getAsDouble() <= point.y() + EPSILON
            && surface.getAsDouble() >= point.y() - drop;
      }
    }
    // A fence or wall stands a block and a half tall, so a body on its top has its feet in the
    // cell above it: read as floorless, a bot perched on a fence post refused every way off it.
    var tall = block(new BlockPos(top.x(), bottom - 1, top.z()));
    if (tall.isPassable() || hazard(tall) || water(tall)) return false;
    var surface = topUnder(tall, point);
    return surface.isPresent()
        && surface.getAsDouble() > bottom
        && surface.getAsDouble() <= point.y() + EPSILON
        && surface.getAsDouble() >= point.y() - drop;
  }

  @Override
  public boolean submerged(Vec3 feet) {
    return inWater(feet);
  }

  boolean inWater(Vec3 feet) {
    return water(block(BlockPos.of(feet)))
        || water(block(BlockPos.of(feet.plus(0, -0.1, 0))))
        || water(block(BlockPos.of(feet.plus(0, 1.62, 0))));
  }

  @Override
  public boolean climbable(Vec3 feet) {
    return Tag.CLIMBABLE.isTagged(block(BlockPos.of(feet)).getType())
        || Tag.CLIMBABLE.isTagged(block(BlockPos.of(feet.plus(0, 1, 0))).getType());
  }

  /** Occupied destination contact, with no fall-immunity credit for water below dry feet. */
  Waypoint.Landing landing(Vec3 feet) {
    if (water(block(BlockPos.of(feet)))) return Waypoint.Landing.WATER;
    return climbable(feet) ? Waypoint.Landing.CLIMB : Waypoint.Landing.GROUND;
  }

  /**
   * Where a body moving to {@code feet} comes down, for its landing forecast: the floor within a
   * step under any footprint point the movement gate may accept a step on (the lowest of them),
   * else the floor it falls onto further down (the highest under its footprint, where it first
   * touches), else below the world, a fall into the void.
   */
  Vec3 contact(Vec3 feet) {
    if (landing(feet) != Waypoint.Landing.GROUND) return feet;
    var step = Double.POSITIVE_INFINITY;
    var fall = Double.NEGATIVE_INFINITY;
    for (var point : footprint(feet)) {
      var near = floorUnder(point, feet.y() - 1.1);
      if (near.isPresent()) step = Math.min(step, near.getAsDouble());
      var far = floorUnder(point, world.getMinHeight());
      if (far.isPresent()) fall = Math.max(fall, far.getAsDouble());
    }
    if (step != Double.POSITIVE_INFINITY) return feet.withY(Math.min(feet.y(), step));
    return feet.withY(fall == Double.NEGATIVE_INFINITY ? world.getMinHeight() - VOID : fall);
  }

  /**
   * The centre, the corners support and footing measure, and the edge corners grounding measures.
   */
  private static List<Vec3> footprint(Vec3 feet) {
    var points = new ArrayList<Vec3>();
    points.add(feet);
    for (var reach : new double[] {0.25, FOOTPRINT}) {
      for (var dx : new double[] {-reach, reach}) {
        for (var dz : new double[] {-reach, reach}) points.add(feet.plus(dx, 0, dz));
      }
    }
    return points;
  }

  /** The top of the first floor (or water surface) under {@code feet} no lower than {@code low}. */
  private OptionalDouble floorUnder(Vec3 feet, double low) {
    var cell = BlockPos.of(feet.plus(0, -EPSILON, 0));
    var bottom = (int) Math.floor(low);
    for (var y = cell.y(); y >= bottom; y--) {
      var floor = block(new BlockPos(cell.x(), y, cell.z()));
      if (water(floor)) return OptionalDouble.of(Math.min(feet.y(), y + 1.0));
      if (!floor.isPassable() && !hazard(floor)) {
        var surface = topUnder(floor, feet);
        if (surface.isPresent())
          return OptionalDouble.of(Math.min(feet.y(), surface.getAsDouble()));
      }
    }
    return OptionalDouble.empty();
  }

  /** A nearby dry bank, including its whole landing footprint, never the open water surface. */
  Optional<Vec3> bankExit(Vec3 from, Vec3 target) {
    var heading = target.minus(from).horizontal();
    if (heading.isZero()) return Optional.empty();
    var direction = heading.normalized();
    var height = Math.floor(from.y()) + 1;
    for (var distance = 0.4; distance <= Math.min(1.4, heading.length()); distance += 0.2) {
      var bank = from.plus(direction.scale(distance)).withY(height);
      if (inside(bank) && clear(bank) && !hazardous(bank) && dryLanding(bank))
        return Optional.of(bank);
    }
    return Optional.empty();
  }

  private boolean dryLanding(Vec3 feet) {
    for (var dx : new double[] {-0.25, 0.25}) {
      for (var dz : new double[] {-0.25, 0.25}) {
        if (!supportAt(feet.plus(dx, 0, dz), 0.1, false)) return false;
      }
    }
    return true;
  }

  double waterSurface(Vec3 feet) {
    var cell = BlockPos.of(feet);
    if (!water(block(cell))) cell = cell.down();
    // Only local, loaded cells: deep immersion rises towards the next eight-block window.
    var top = Math.min(world.getMaxHeight() - 1, cell.y() + 8);
    while (cell.y() < top && water(block(cell.up()))) cell = cell.up();
    return cell.y() + 1.0;
  }

  private boolean any(BoundingBox box, Predicate<Block> predicate) {
    for (var x = (int) Math.floor(box.getMinX());
        x <= (int) Math.floor(box.getMaxX() - EPSILON);
        x++) {
      for (var y = (int) Math.floor(box.getMinY());
          y <= (int) Math.floor(box.getMaxY() - EPSILON);
          y++) {
        for (var z = (int) Math.floor(box.getMinZ());
            z <= (int) Math.floor(box.getMaxZ() - EPSILON);
            z++) {
          var cell = new BlockPos(x, y, z);
          if (!loaded(cell) || predicate.test(block(cell))) return true;
        }
      }
    }
    return false;
  }

  /**
   * The top of {@code block}'s collision under {@code point}'s column, from its actual collision
   * boxes rather than their union: a stair's union box is a full block high even over its low step,
   * so a body passing a stair or between slab and stair cells read as having no floor.
   */
  private static OptionalDouble topUnder(Block block, Vec3 point) {
    var top = Double.NEGATIVE_INFINITY;
    for (var box : block.getCollisionShape().getBoundingBoxes()) {
      var minX = block.getX() + box.getMinX();
      var maxX = block.getX() + box.getMaxX();
      var minZ = block.getZ() + box.getMinZ();
      var maxZ = block.getZ() + box.getMaxZ();
      if (point.x() >= minX && point.x() < maxX && point.z() >= minZ && point.z() < maxZ)
        top = Math.max(top, block.getY() + box.getMaxY());
    }
    return top == Double.NEGATIVE_INFINITY ? OptionalDouble.empty() : OptionalDouble.of(top);
  }

  private boolean loaded(BlockPos cell) {
    return world.isChunkLoaded(cell.x() >> 4, cell.z() >> 4);
  }

  private Block block(BlockPos cell) {
    return world.getBlockAt(cell.x(), cell.y(), cell.z());
  }

  private static boolean water(Block block) {
    return BodyFluids.containsWater(block);
  }

  private static boolean hazard(Block block) {
    if (HAZARDS.contains(block.getType())) return true;
    return (block.getType() == Material.CAMPFIRE || block.getType() == Material.SOUL_CAMPFIRE)
        && block.getBlockData() instanceof Lightable light
        && light.isLit();
  }

  /**
   * The body at {@code feet}, shrunk by {@link #EPSILON} at the feet and the head: as in vanilla,
   * touching a floor or a ceiling is not colliding with it. Only lifting the feet made a swimmer
   * whose head buoyancy had pressed against a ceiling collide where it already floated, so every
   * move read as blocked and it froze in place. Side faces keep their full extent, so a body flush
   * against a block still counts as touching it and does not step up onto stall counters or roofs
   * it could not climb down from.
   */
  private static BoundingBox box(Vec3 feet) {
    var body = AABB.playerAt(feet, false);
    return new BoundingBox(
        body.min().x(),
        body.min().y() + EPSILON,
        body.min().z(),
        body.max().x(),
        body.max().y() - EPSILON,
        body.max().z());
  }
}
