package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Features;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.SplittableRandom;
import java.util.function.Predicate;

/** Lays a {@link Trial} out in a town. The same seed always gives the same. */
final class Site {

  static final int BLASTS = 10;

  /** How wide a hole a bomb arrow of power 10 digs, as a radius in blocks. */
  static final double HOLE = 10 * Course.Shelling.HOLE_PER_POWER;

  private static final int PIT_DEPTH = 3;
  private static final int TRENCH_WIDTH = 4;
  private static final int RIVER_WIDTH = 6;
  private static final int RIVER_DEPTH = 3;
  private static final int ROOM = 3;
  private static final int CHUNK = 16;
  private static final int TRIES = 10_000;

  /** A walk shorter than this says little. */
  private static final double FAR = 48;

  /** How far beside the straight way a blast may fall. */
  private static final double ASTRAY = 6;

  private static final double EPSILON = 0.01;

  private final Town town;
  private final Landscape land;
  private final SplittableRandom random;
  private final List<Spot> posts;

  Site(Town town, Map<Cell, List<Spot>> posts, Landscape land, long seed) {
    this.town = town;
    this.land = land;
    random = new SplittableRandom(seed);
    var area = town.area();
    this.posts =
        posts.entrySet().stream()
            .filter(entry ->
                area.contains(
                    new com.shepherdjerred.thestorm.war.domain.Tile(
                        entry.getKey().x(), entry.getKey().z())))
            .flatMap(entry -> entry.getValue().stream())
            .sorted(
                Comparator.comparingDouble(Spot::x)
                    .thenComparingDouble(Spot::z)
                    .thenComparingDouble(Spot::y))
            .toList();
  }

  /** Changes the land as {@code trial} has it, and says what is asked there. */
  Trial.Mission lay(Trial trial) {
    return switch (trial) {
      case WALK -> walk();
      case CRATERED -> cratered();
      case PIT -> pit();
      case WALLED -> walled();
      case TRENCH -> trench();
      case RIVER -> river();
    };
  }

  static Vec3 at(Spot spot) {
    return new Vec3(spot.x(), spot.y(), spot.z());
  }

  private static Cell chunk(Vec3 at) {
    return Cell.at((int) Math.floor(at.x()), (int) Math.floor(at.z()));
  }

  private Spot any(Predicate<Spot> wanted) {
    var fitting = posts.stream().filter(wanted).toList();
    if (fitting.isEmpty()) throw new IllegalStateException("no such place in the " + town.name());
    return fitting.get(random.nextInt(fitting.size()));
  }

  private static Predicate<Spot> beyond(Vec3 from) {
    return spot -> at(spot).horizontalDistance(from) >= FAR;
  }

  private static Trial.Mission mission(List<Spot> starts, Spot post, Predicate<Sighting> through) {
    return new Trial.Mission(starts, chunk(at(post)), post, through);
  }

  /**
   * At the chunk it was sent to, and keeping its position there. It used to have to stand still for
   * a second as well. An automaton with its side about it paces its position from the moment it
   * gets there, so that counted some 40 ticks of pacing as travel: times and lengths measured
   * before are longer and are not to be held against these.
   */
  private static Predicate<Sighting> arrived(Spot post) {
    var goal = chunk(at(post));
    return seen -> seen.condition().posted() && beside(goal, seen.stance().pos());
  }

  /** In {@code chunk}, or as near to it as a position inside is taken up from. */
  private static boolean beside(Cell chunk, Vec3 at) {
    return outside(at.x(), chunk.x()) <= Features.SLOT_RADIUS
        && outside(at.z(), chunk.z()) <= Features.SLOT_RADIUS;
  }

  /** How far {@code at} is from {@code chunk} along one axis. */
  private static double outside(double at, int chunk) {
    var low = (double) chunk * CHUNK;
    return Math.max(low - at, at - (low + CHUNK));
  }

  private Trial.Mission walk() {
    var start = any(spot -> posts.stream().anyMatch(beyond(at(spot))));
    var post = any(beyond(at(start)));
    return mission(List.of(start), post, arrived(post));
  }

  private Trial.Mission cratered() {
    var area = town.area();
    var west = chunks(area.from().x());
    var row = west.get(random.nextInt(west.size()));
    var starts = new ArrayList<>(posts.stream().filter(in(row)).toList());
    Collections.shuffle(starts, Random.from(random.split()));
    var squad = List.copyOf(starts.subList(0, Trial.CRATERED.squad()));
    var post = any(spot -> chunk(at(spot)).x() == area.to().x());
    for (var n = 0; n < BLASTS; n++) land.crater(blast(squad, post, n), HOLE);
    return mission(squad, post, arrived(post));
  }

  private List<Cell> chunks(int x) {
    return posts.stream()
        .map(spot -> chunk(at(spot)))
        .filter(cell -> cell.x() == x)
        .distinct()
        .toList();
  }

  private static Predicate<Spot> in(Cell cell) {
    return spot -> chunk(at(spot)).equals(cell);
  }

  /** Where the {@code n}th blast falls: near the straight way, and not on either end of it. */
  private BlockPos blast(List<Spot> squad, Spot post, int n) {
    var from = at(squad.getFirst());
    var way = at(post).minus(from);
    for (var tries = 0; tries < TRIES; tries++) {
      var along = (n + random.nextDouble()) / BLASTS;
      // No end of the way has room for its share, so those fall anywhere along it.
      if (tries > BLASTS) along = random.nextDouble();
      var at =
          from.plus(way.scale(along))
              .plus(random.nextDouble(-ASTRAY, ASTRAY), 0, random.nextDouble(-ASTRAY, ASTRAY));
      var clear = HOLE + ROOM;
      if (at.horizontalDistance(at(post)) > clear + ASTRAY
          && squad.stream().allMatch(spot -> at(spot).horizontalDistance(at) > clear)) {
        return BlockPos.of(at.withY(Town.GROUND - 1));
      }
    }
    throw new IllegalStateException("no room for a blast in the " + town.name());
  }

  /** The corner of a crossroads: five by five blocks of open road, with somewhere to go to. */
  private BlockPos crossroads() {
    var corners =
        posts.stream()
            .map(spot -> chunk(at(spot)))
            .distinct()
            .map(cell -> new BlockPos(cell.x() * CHUNK, Town.GROUND, cell.z() * CHUNK))
            .filter(corner ->
                posts.stream()
                    .anyMatch(beyond(corner.feet().plus(ROOM / 2.0 + 0.5, 0, ROOM / 2.0 + 0.5))))
            .toList();
    return corners.get(random.nextInt(corners.size()));
  }

  private Trial.Mission pit() {
    var corner = crossroads().offset(1, 0, 1);
    land.fill(corner.offset(0, -PIT_DEPTH, 0), corner.offset(ROOM - 1, -1, ROOM - 1), Stuff.AIR);
    return confined(corner, Town.GROUND - PIT_DEPTH);
  }

  private Trial.Mission walled() {
    var corner = crossroads().offset(1, 0, 1);
    land.fill(corner.offset(-1, -1, -1), corner.offset(ROOM, ROOM, ROOM), Stuff.RUBBLE);
    land.fill(corner, corner.offset(ROOM - 1, ROOM - 1, ROOM - 1), Stuff.AIR);
    return confined(corner, Town.GROUND);
  }

  /** Has one get out of the three by three blocks at {@code corner}. */
  private Trial.Mission confined(BlockPos corner, int y) {
    var middle = ROOM / 2.0;
    var start = new Spot(corner.x() + middle, y, corner.z() + middle);
    return mission(
        List.of(start),
        any(beyond(at(start))),
        seen -> {
          var at = seen.stance().pos();
          var aside = Math.max(Math.abs(at.x() - start.x()), Math.abs(at.z() - start.z()));
          return aside > middle && at.y() >= Town.GROUND - EPSILON;
        });
  }

  private Trial.Mission trench() {
    // Down to the lowest layer, which nobody breaks.
    var deep = Town.GROUND - 1 - land.bounds().origin().y();
    return across(Trial.TRENCH, new Cut(TRENCH_WIDTH, deep, Stuff.AIR));
  }

  private Trial.Mission river() {
    return across(Trial.RIVER, new Cut(RIVER_WIDTH, RIVER_DEPTH, Stuff.WATER));
  }

  private record Cut(int width, int depth, Stuff with) {}

  /** Cuts the town in two along a street, and has {@code trial}'s squad cross to the east. */
  private Trial.Mission across(Trial trial, Cut cut) {
    var area = town.area();
    var bounds = land.bounds();
    var chunk =
        new Cell(
            random.nextInt(area.from().x() + 1, area.to().x() + 1),
            random.nextInt(area.from().z(), area.to().z() + 1));
    var near = chunk.x() * CHUNK;
    var low = new BlockPos(near, Town.GROUND - cut.depth(), bounds.origin().z());
    var high = low.offset(cut.width() - 1, cut.depth() - 1, bounds.sizeZ() - 1);
    land.fill(low, high, cut.with());
    var far = near + cut.width();
    var starts = new ArrayList<Spot>();
    for (var n = 0; n < trial.squad(); n++) {
      starts.add(new Spot(near - 4.5 - n, Town.GROUND, chunk.z() * CHUNK + 2.5));
    }
    return mission(
        List.copyOf(starts),
        any(in(chunk).and(spot -> spot.x() > far + 1)),
        seen -> {
          var at = seen.stance().pos();
          return at.x() >= far && at.y() >= Town.GROUND - EPSILON;
        });
  }
}
