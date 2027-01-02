package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.Arrays;

/**
 * Which sprint leaps can be flown from a cell. Every shape of leap is flown once in open air, which
 * yields the cells it passes through and lands on; certifying one afterwards is reading those.
 */
final class Leaps implements LeapFlights {
  static final int DIRECTIONS = 8;
  static final int SHORTEST = 2;
  static final int LONGEST = 4;

  private static final int[] DX = {1, -1, 0, 0, 1, 1, -1, -1};
  private static final int[] DZ = {0, 0, 1, -1, 1, -1, 1, -1};
  private static final int SPANS = LONGEST - SHORTEST + 1;
  private static final int DESCENTS = NavGraph.MAX_JUMP_DESCENT + 2;

  private final Footing footing;
  private int x;
  private int y;
  private int z;
  private int offset;

  /** Flown when the first leap is asked about. */
  private static final class Flown {
    private static final RunUp[] RUN_UPS = new RunUp[DIRECTIONS * 2];
    private static final LeapFlight[] FLIGHTS =
        new LeapFlight[DIRECTIONS * SPANS * DESCENTS * 2 * 2];

    private static final int[] FEWEST = new int[DIRECTIONS * SPANS];

    static {
      for (var direction = 0; direction < DIRECTIONS; direction++) fly(direction);
      for (var course = 0; course < FEWEST.length; course++) FEWEST[course] = fewest(course);
    }

    private static int fewest(int course) {
      var first = course * DESCENTS * 4;
      return Arrays.stream(FLIGHTS, first, first + DESCENTS * 4)
          .mapToInt(LeapFlight::fewestTicks)
          .min()
          .orElseThrow();
    }

    private static void fly(int direction) {
      for (var from = 0; from < 2; from++) {
        RUN_UPS[direction * 2 + from] = new RunUp(DX[direction], DZ[direction], from);
        for (var span = SHORTEST; span <= LONGEST; span++)
          for (var descent = -1; descent < DESCENTS - 1; descent++)
            for (var to = 0; to < 2; to++)
              FLIGHTS[index(direction, span, descent) * 4 + from * 2 + to] =
                  new LeapFlight(
                      new LeapFlight.Course(DX[direction] * span, -descent, DZ[direction] * span),
                      from,
                      to);
      }
    }
  }

  Leaps(Footing footing) {
    this.footing = footing;
  }

  static int dx(int direction) {
    return DX[direction];
  }

  static int dz(int direction) {
    return DZ[direction];
  }

  private static int index(int direction, int span, int descent) {
    return (direction * SPANS + span - SHORTEST) * DESCENTS + descent + 1;
  }

  /** The fewest ticks any leap of {@code span} cells in {@code direction} takes. */
  static int fewestTicks(int direction, int span) {
    return Flown.FEWEST[direction * SPANS + span - SHORTEST];
  }

  @Override
  public boolean runUp(int direction, int fromX, int fromY, int fromZ) {
    x = fromX;
    y = fromY;
    z = fromZ;
    offset = -footing.halfOffset(x, y, z);
    return Flown.RUN_UPS[direction * 2 + offset].clear(footing, x, y, z);
  }

  @Override
  public int duration(int direction, int span, int descent) {
    var toX = x + DX[direction] * span;
    var toZ = z + DZ[direction] * span;
    var wet = footing.swims(toX, y - descent, toZ);
    var landing = -footing.halfOffset(toX, y - descent, toZ);
    var flight = Flown.FLIGHTS[index(direction, span, descent) * 4 + offset * 2 + landing];
    return wet ? flight.intoWater(footing, x, y, z) : flight.ontoGround(footing, x, y, z);
  }
}
