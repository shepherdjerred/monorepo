package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.util.List;
import java.util.stream.IntStream;
import java.util.stream.Stream;

/**
 * One race. Its best times belong to its id, so a course that is laid out anew needs a new id.
 *
 * @param id stable and unique
 * @param name what players call it
 * @param start where it begins
 * @param rings the middle of every ring, in order; the clock runs from the first to the last
 */
public record Course(String id, String name, Start start, List<Point> rings) {

  /** Rings closer than this, seen from above, leave no time to steer. */
  private static final double CLOSEST = 40;

  /** The cosine of the sharpest turn at a ring. */
  private static final double SHARPEST = 0.3;

  /**
   * Where a race begins.
   *
   * @param board the foot of the board that shows the best times
   * @param deck where racers wait for the countdown
   * @param launch where every racer leaves from, in the open air before the deck
   */
  public record Start(Point board, Point deck, Point launch) {}

  public Course {
    rings = List.copyOf(rings);
    if (!id.matches("[a-z][a-z_]{2,31}") || name.isBlank()) {
      throw new IllegalArgumentException("a course needs an id and a name");
    }
    if (rings.size() < 3) {
      throw new IllegalArgumentException(id + " needs at least three rings");
    }
    for (var ring = 0; ring < rings.size(); ring++) {
      var before = ring == 0 ? start.launch() : rings.get(ring - 1);
      if (flat(before, rings.get(ring)) < CLOSEST) {
        throw new IllegalArgumentException(id + " ring " + ring + " is too close");
      }
      if (ring + 1 < rings.size()
          && way(before, rings.get(ring)).dot(way(rings.get(ring), rings.get(ring + 1)))
              < SHARPEST) {
        throw new IllegalArgumentException(id + " turns too sharply at ring " + ring);
      }
    }
  }

  private static double flat(Point from, Point to) {
    return Math.hypot(to.x() - from.x(), to.z() - from.z());
  }

  private static Point way(Point from, Point to) {
    return to.minus(from).unit();
  }

  /** Ring {@code index}, facing halfway between the way to it and the way on. */
  public Ring ring(int index, double radius) {
    var center = rings.get(index);
    var in = way(index == 0 ? start.launch() : rings.get(index - 1), center);
    var facing = index + 1 == rings.size() ? in : in.plus(way(center, rings.get(index + 1))).unit();
    return new Ring(center, facing, radius);
  }

  /** The way racers leave. */
  public Point heading() {
    return way(start.launch(), rings.getFirst());
  }

  /** From the launch through every ring. */
  public double length() {
    return legs().mapToDouble(leg -> leg.from().distance(leg.to())).sum();
  }

  /** How far {@code at} is from the line racers fly. */
  public double distance(Point at) {
    return legs().mapToDouble(leg -> at.distance(leg.from(), leg.to())).min().orElseThrow();
  }

  private record Leg(Point from, Point to) {}

  private Stream<Leg> legs() {
    return IntStream.range(0, rings.size())
        .mapToObj(
            ring -> new Leg(ring == 0 ? start.launch() : rings.get(ring - 1), rings.get(ring)));
  }
}
