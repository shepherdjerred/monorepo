package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.brain.NpcBrain;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.util.BoundingBox;

/** Checks an authored location against its actual terrain, without loading neighboring chunks. */
final class NpcPlacement {
  enum Problem {
    OUTSIDE_WORLD("outside the world bounds"),
    UNLOADED("terrain is not loaded"),
    OBSTRUCTED("body clearance is blocked"),
    HAZARDOUS("terrain is hazardous"),
    UNSUPPORTED("there is no ground beneath the feet"),
    NO_WATERLINE("there is no water surface at the boat's berth");

    private final String description;

    Problem(String description) {
      this.description = description;
    }

    @Override
    public String toString() {
      return description;
    }
  }

  private static final double FOOT_HALF_WIDTH = 0.3;
  private static final double FOOT_HEIGHT = 1.8;
  private static final double HORSE_HALF_WIDTH = 0.7;
  private static final double MOUNTED_HORSE_HEIGHT = 3.05;
  private static final double BOAT_HALF_WIDTH = 0.6875;
  private static final double MOUNTED_BOAT_HEIGHT = 2.2;
  private static final double SUPPORT_DEPTH = 0.125;
  private static final double SUPPORT_HALF_WIDTH = 0.125;
  private static final double FINAL_STEP_RANGE = 1.5;
  private static final double MOUNTED_FINAL_STEP_RANGE = 2.0;
  private static final Set<Material> HAZARDS =
      EnumSet.of(
          Material.LAVA,
          Material.FIRE,
          Material.SOUL_FIRE,
          Material.CAMPFIRE,
          Material.SOUL_CAMPFIRE,
          Material.MAGMA_BLOCK,
          Material.CACTUS,
          Material.SWEET_BERRY_BUSH,
          Material.WITHER_ROSE,
          Material.POWDER_SNOW,
          Material.POINTED_DRIPSTONE,
          Material.COBWEB);

  private record Clearance(World world, BoundingBox body, boolean boat) {}

  private NpcPlacement() {}

  static List<String> reloadProblems(
      Content proposed,
      Function<Spot, Location> locate,
      BiFunction<Location, Mount, Optional<String>> placementProblem) {
    var problems = new ArrayList<String>();
    BiFunction<Spot, Mount, Optional<String>> check =
        (spot, mount) -> placementProblem.apply(locate.apply(spot), mount);
    for (var npc : proposed.sortedNpcs()) {
      checkPlace(npc, "home", npc.home(), check).ifPresent(problems::add);
      var places = new LinkedHashSet<String>();
      proposed
          .schedule(npc)
          .ifPresent(schedule -> {
            schedule.shelter().ifPresent(places::add);
            schedule.slots().forEach(slot -> places.addAll(slot.activity().places()));
          });
      places.remove(NpcBrain.HOME);
      for (var place : places) {
        checkPlace(npc, place, Objects.requireNonNull(proposed.places().get(place)), check)
            .ifPresent(problems::add);
      }
    }
    return List.copyOf(problems);
  }

  private static Optional<String> checkPlace(
      NpcDefinition npc, String place, Spot spot, BiFunction<Spot, Mount, Optional<String>> check) {
    return check
        .apply(spot, npc.mount())
        .map(problem -> npc.id() + " " + place + " " + spot + ": " + problem);
  }

  static Optional<Problem> problem(Location at, Mount mount) {
    var body = body(at, mount);
    var world = at.getWorld();
    if (!withinWorld(world, body)) {
      return Optional.of(Problem.OUTSIDE_WORLD);
    }
    var boat = mount instanceof Mount.Boat;
    var obstruction = clearance(new Clearance(world, body, boat));
    if (obstruction.isPresent()) {
      return obstruction;
    }
    return boat ? waterline(at) : support(at);
  }

  /** A short connector over nearly level ground after the native path ends near its goal. */
  static boolean clearFinalStep(Location start, Location end, Mount mount) {
    var world = start.getWorld();
    var range = mount instanceof Mount.Horse ? MOUNTED_FINAL_STEP_RANGE : FINAL_STEP_RANGE;
    if (mount instanceof Mount.Boat
        || !world.equals(end.getWorld())
        || Math.abs(start.getY() - end.getY()) > SUPPORT_DEPTH
        || start.distanceSquared(end) > range * range) {
      return false;
    }
    // The union of both body boxes conservatively covers the whole swept body.
    var sweep = body(start, mount).union(body(end, mount));
    if (!withinWorld(world, sweep) || clearance(new Clearance(world, sweep, false)).isPresent()) {
      return false;
    }
    return supportedSegment(start, end);
  }

  private static boolean supportedSegment(Location start, Location end) {
    var steps = Math.max(1, (int) Math.ceil(start.distance(end) / SUPPORT_DEPTH));
    var delta = end.toVector().subtract(start.toVector()).multiply(1.0 / steps);
    var sample = start.clone();
    for (var step = 0; step < steps; step++) {
      if (support(sample).isPresent()) {
        return false;
      }
      sample.add(delta);
    }
    return support(end).isEmpty();
  }

  private static BoundingBox body(Location at, Mount mount) {
    return switch (mount) {
      case Mount.None() -> box(at, FOOT_HALF_WIDTH, FOOT_HEIGHT);
      case Mount.Horse _ -> box(at, HORSE_HALF_WIDTH, MOUNTED_HORSE_HEIGHT);
      case Mount.Boat _ -> box(at, BOAT_HALF_WIDTH, MOUNTED_BOAT_HEIGHT);
    };
  }

  private static BoundingBox box(Location at, double halfWidth, double height) {
    return new BoundingBox(
        at.getX() - halfWidth,
        at.getY(),
        at.getZ() - halfWidth,
        at.getX() + halfWidth,
        at.getY() + height,
        at.getZ() + halfWidth);
  }

  private static boolean withinWorld(World world, BoundingBox body) {
    var border = world.getWorldBorder();
    return body.getMinY() >= world.getMinHeight()
        && body.getMaxY() <= world.getMaxHeight()
        && border.isInside(new Location(world, body.getMinX(), body.getMinY(), body.getMinZ()))
        && border.isInside(new Location(world, body.getMaxX(), body.getMaxY(), body.getMaxZ()));
  }

  private static Optional<Problem> clearance(Clearance probe) {
    var body = probe.body();
    var minX = Location.locToBlock(body.getMinX());
    var minZ = Location.locToBlock(body.getMinZ());
    var maxX = Location.locToBlock(Math.nextDown(body.getMaxX()));
    var maxZ = Location.locToBlock(Math.nextDown(body.getMaxZ()));
    for (var x = minX; x <= maxX; x++) {
      for (var z = minZ; z <= maxZ; z++) {
        if (!probe.world().isChunkLoaded(x >> 4, z >> 4)) {
          return Optional.of(Problem.UNLOADED);
        }
        var obstruction = columnProblem(probe, x, z);
        if (obstruction.isPresent()) {
          return obstruction;
        }
      }
    }
    return Optional.empty();
  }

  private static Optional<Problem> columnProblem(Clearance probe, int x, int z) {
    var world = probe.world();
    var body = probe.body();
    var feet = Location.locToBlock(body.getMinY());
    var head = Location.locToBlock(Math.nextDown(body.getMaxY()));
    // Collision shapes for walls and fences may project up from the cell below the feet.
    for (var y = Math.max(world.getMinHeight(), feet - 1); y <= head; y++) {
      var block = world.getBlockAt(x, y, z);
      var material = block.getType();
      if (material.isAir()) {
        continue;
      }
      if (y >= feet
          && hazardous(block)
          && !(probe.boat() && y == feet && material == Material.WATER)) {
        return Optional.of(Problem.HAZARDOUS);
      }
      if (overlaps(block, body)) {
        return Optional.of(Problem.OBSTRUCTED);
      }
    }
    return Optional.empty();
  }

  private static Optional<Problem> support(Location at) {
    var probe = box(at.clone().subtract(0, SUPPORT_DEPTH, 0), SUPPORT_HALF_WIDTH, SUPPORT_DEPTH);
    var world = at.getWorld();
    if (probe.getMinY() < world.getMinHeight()) {
      return Optional.of(Problem.UNSUPPORTED);
    }
    var x = at.getBlockX();
    var z = at.getBlockZ();
    for (var y = Location.locToBlock(probe.getMinY()); y <= at.getBlockY(); y++) {
      var block = world.getBlockAt(x, y, z);
      if (hazardous(block)) {
        return Optional.of(Problem.HAZARDOUS);
      }
      if (!block.getType().isAir() && overlaps(block, probe)) {
        return Optional.empty();
      }
    }
    return Optional.of(Problem.UNSUPPORTED);
  }

  private static Optional<Problem> waterline(Location at) {
    var y = at.getBlockY();
    var world = at.getWorld();
    var water = world.getBlockAt(at.getBlockX(), y, at.getBlockZ());
    var overWater =
        y > world.getMinHeight()
            && world.getBlockAt(at.getBlockX(), y - 1, at.getBlockZ()).getType() == Material.WATER;
    return water.getType() == Material.WATER || (overWater && water.getType().isAir())
        ? Optional.empty()
        : Optional.of(Problem.NO_WATERLINE);
  }

  private static boolean hazardous(Block block) {
    var material = block.getType();
    return HAZARDS.contains(material)
        || block.isLiquid()
        || (!material.isAir()
            && block.getBlockData() instanceof Waterlogged data
            && data.isWaterlogged());
  }

  private static boolean overlaps(Block block, BoundingBox box) {
    return block
        .getCollisionShape()
        .overlaps(box.clone().shift(-block.getX(), -block.getY(), -block.getZ()));
  }
}
