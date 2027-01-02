package com.shepherdjerred.thestorm.sndbots.domain.map;

/**
 * Which sprint leaps lead out of a cell: short gaps on the original floating platforms need one,
 * sometimes downwards. In each direction and for each span, the highest landing that can be flown
 * to.
 */
final class LeapRules {
  private static final int DEEPEST = NavGraph.MAX_JUMP_DESCENT;

  /** Takes each leap found. */
  interface Sink {
    void leap(int toX, int toY, int toZ, int ticks);
  }

  private final Footing footing;
  private final LeapFlights leaps;
  private final Sink sink;
  private Reckoning reckoning = Reckoning.EVERYTHING;
  private int x;
  private int y;
  private int z;

  // The floor under the column a leap last passed over, or Footing.NONE if it may be under it.
  private int floor;
  // Whether a higher landing in this column was not looked into, being no use.
  private boolean passedOver;

  LeapRules(Footing footing, LeapFlights flights, Sink sink) {
    this.footing = footing;
    this.sink = sink;
    leaps = flights;
  }

  /** Stands the body in a cell. */
  void at(int fromX, int fromY, int fromZ, Reckoning caller) {
    x = fromX;
    y = fromY;
    z = fromZ;
    reckoning = caller;
  }

  /** How many cells straight ahead are no dearer to walk to than to leap to. */
  int walked(int direction) {
    if (!plain(x, z)) return 0;
    var spent = 0f;
    for (var cells = 1; cells <= Leaps.LONGEST; cells++) {
      if (!ahead(direction, cells)) return cells - 1;
      var diagonal = Leaps.dx(direction) != 0 && Leaps.dz(direction) != 0;
      spent +=
          reckoning.onFoot(
              x + Leaps.dx(direction) * cells,
              y,
              z + Leaps.dz(direction) * cells,
              diagonal ? NavGraph.DIAGONAL_COST : NavGraph.WALK_COST);
      if (cells >= Leaps.SHORTEST && spent > least(direction, cells)) return cells - 1;
    }
    return Leaps.LONGEST;
  }

  /** Whether the last of so many cells straight ahead is a plain step on from the one before. */
  private boolean ahead(int direction, int cells) {
    var dx = Leaps.dx(direction);
    var dz = Leaps.dz(direction);
    var toX = x + dx * cells;
    var toZ = z + dz * cells;
    if (!plain(toX, toZ)) return false;
    return dx == 0 || dz == 0 || (footing.fits(toX - dx, y, toZ) && footing.fits(toX, y, toZ - dz));
  }

  /**
   * Level with the body, dry to over its head, clear and with ground under it, so that nowhere else
   * in the column can be leapt to.
   */
  private boolean plain(int toX, int toZ) {
    var feet = footing.at(toX, y, toZ);
    var head = footing.at(toX, y + 1, toZ);
    return ((feet | head) & (CellCode.BLOCKS | CellCode.SWIM | CellCode.SLOW)) == 0
        && footing.standable(toX, y - 1, toZ);
  }

  /** The least any leap of {@code span} cells costs. */
  private float least(int direction, int span) {
    return Leaps.fewestTicks(direction, span) + reckoning.leapPreparation();
  }

  /**
   * Finds the leaps in one direction.
   *
   * @param walked how many cells straight ahead need no leap, all level with this one
   */
  void from(int direction, int walked) {
    if (walked >= Leaps.LONGEST || footing.swims(x, y, z) || !footing.standable(x, y - 1, z))
      return;
    if (!leaps.runUp(direction, x, y, z)) return;
    floor = y - 1;
    if (walked == 0) passOver(x + Leaps.dx(direction), z + Leaps.dz(direction));
    for (var span = Math.max(Leaps.SHORTEST, walked + 1); span <= Leaps.LONGEST; span++)
      over(direction, span);
  }

  /** Finds the floor of a column a leap passes over. */
  private void passOver(int toX, int toZ) {
    for (var level = y + 1; level >= y - DEEPEST; level--)
      if (!footing.passable(toX, level, toZ)) {
        floorAt(level);
        return;
      }
    floor = Footing.NONE;
  }

  /**
   * Takes the first block down the next column as the floor a leap is above there. Whether it is: a
   * body two blocks high comes in under it only from over a floor at least three lower.
   */
  private boolean floorAt(int level) {
    floor = floor >= level - 2 ? level : Footing.NONE;
    return floor != Footing.NONE;
  }

  private void over(int direction, int span) {
    var toX = x + Leaps.dx(direction) * span;
    var toZ = z + Leaps.dz(direction) * span;
    var blocked = false;
    passedOver = false;
    for (var descent = -1; descent <= DEEPEST; descent++) {
      if (!blocked && !footing.passable(toX, y - descent, toZ)) {
        // Nothing under the floor can be leapt to.
        if (floorAt(y - descent)) return;
        blocked = true;
      }
      if (landing(toX, y - descent, toZ) && settles(direction, span, descent)) break;
    }
    if (!blocked) passOver(toX, toZ);
  }

  private boolean landing(int toX, int toY, int toZ) {
    return footing.node(toX, toY, toZ)
        && (footing.standable(toX, toY - 1, toZ) || footing.swims(toX, toY, toZ));
  }

  /** Whether the leap ends at this landing, or at a higher one that was passed over. */
  private boolean settles(int direction, int span, int descent) {
    var toX = x + Leaps.dx(direction) * span;
    var toZ = z + Leaps.dz(direction) * span;
    if (reckoning.beaten(toX, y - descent, toZ, least(direction, span))) {
      passedOver = true;
      return false;
    }
    if (passedOver && caught(direction, span, descent)) return true;
    var ticks = leaps.duration(direction, span, descent);
    if (ticks == 0) return false;
    sink.leap(toX, y - descent, toZ, ticks);
    return true;
  }

  /** Whether a leap can be flown to a landing higher than {@code below}. */
  private boolean caught(int direction, int span, int below) {
    var toX = x + Leaps.dx(direction) * span;
    var toZ = z + Leaps.dz(direction) * span;
    for (var descent = -1; descent < below; descent++)
      if (landing(toX, y - descent, toZ) && leaps.duration(direction, span, descent) != 0)
        return true;
    return false;
  }
}
