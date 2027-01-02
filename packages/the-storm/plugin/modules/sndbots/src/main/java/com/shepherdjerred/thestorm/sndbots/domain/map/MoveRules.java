package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;

/**
 * Every step a body can make from one cell: walk, jump up, walk off an edge, sprint leap, climb and
 * swim. The baked graph and the live search both take their steps from here, so they can never
 * disagree about how a body moves. Holds the cell it is working on, so one thread uses one.
 */
public final class MoveRules {

  /**
   * How many times longer a step into, out of or through a cobweb takes: vanilla scales a body's
   * motion in one to a quarter across and a twentieth down.
   */
  static final float COBWEB_SLOWDOWN = 4;

  // A stair step or a slab: vanilla walks a body up one this high.
  private static final double HALF_STEP = 0.5;
  private static final float[] DROPS = drops();

  private final Footing footing;
  private final LeapRules leaps;
  private final Moves moves = new Moves();
  private int x;
  private int y;
  private int z;
  private int here;
  private boolean slowed;

  public MoveRules(Footing footing) {
    this(footing, new Leaps(footing));
  }

  private MoveRules(Footing footing, LeapFlights flights) {
    this.footing = footing;
    leaps = new LeapRules(footing, flights, this::leap);
  }

  /**
   * The rules a map is baked with. They fly each leap where it is, as shipped maps always have: a
   * flight that only just reaches water can end a rounding error to either side of it, and which
   * side depends on where in the world it is.
   */
  static MoveRules baking(Footing footing) {
    return new MoveRules(footing, new FlightCorridor(footing));
  }

  private static float[] drops() {
    var costs = new float[256];
    for (var depth = 1; depth < costs.length; depth++) costs[depth] = TraversalCosts.drop(depth);
    return costs;
  }

  /** Stands the body in a cell, as its blocks are now. */
  public MoveRules at(int fromX, int fromY, int fromZ) {
    x = fromX;
    y = fromY;
    z = fromZ;
    here = footing.at(x, y, z);
    slowed = slowsBody(x, y, z);
    moves.clear();
    return this;
  }

  /** Every step out of the cell. Each question overwrites the last one's answer. */
  public Moves all() {
    moves.clear();
    leaps.at(x, y, z, Reckoning.EVERYTHING);
    for (var direction = 0; direction < Leaps.DIRECTIONS; direction++) {
      step(Leaps.dx(direction), Leaps.dz(direction));
      leaps.from(direction, 0);
    }
    vertical();
    return moves;
  }

  /**
   * Every step that could be part of the cheapest way anywhere. Leaves out leaps to places that are
   * as cheap to walk to straight along the ground, which on open ground is all of them.
   */
  public Moves useful(Reckoning reckoning) {
    moves.clear();
    leaps.at(x, y, z, reckoning);
    for (var direction = 0; direction < Leaps.DIRECTIONS; direction++) {
      step(Leaps.dx(direction), Leaps.dz(direction));
      leaps.from(direction, leaps.walked(direction));
    }
    vertical();
    return moves;
  }

  /** Every step out of the cell except sprint leaps. */
  public Moves withoutLeaps() {
    moves.clear();
    for (var direction = 0; direction < Leaps.DIRECTIONS; direction++)
      step(Leaps.dx(direction), Leaps.dz(direction));
    vertical();
    return moves;
  }

  /** Only the step one cell across in {@code (dx, dz)}: level, up one, or down any distance. */
  public Moves across(int dx, int dz) {
    moves.clear();
    step(dx, dz);
    return moves;
  }

  /** Only the fall straight down, as once the block underfoot is dug away. */
  public Moves down() {
    moves.clear();
    descend(x, z);
    return moves;
  }

  /** Only the jump straight up, onto a block put where the body stood. */
  public Moves hoist() {
    moves.clear();
    if (footing.node(x, y + 1, z)) {
      moves.to(x, y + 1, z);
      by(Hop.JUMP, NavGraph.JUMP_COST, 0);
    }
    return moves;
  }

  /** Walk level, jump up one, or descend a fall along one direction. */
  private void step(int dx, int dz) {
    if (levelStep(dx, dz) || upwardStep(dx, dz)) return;
    var diagonal = dx != 0 && dz != 0;
    if (!footing.fits(x + dx, y, z + dz) || (diagonal && !clearCorner(y, dx, dz))) return;
    descend(x + dx, z + dz);
  }

  private boolean levelStep(int dx, int dz) {
    var diagonal = dx != 0 && dz != 0;
    if (!footing.node(x + dx, y, z + dz) || (diagonal && !clearCorner(y, dx, dz))) return false;
    if (diagonal && !fluidCorner(dx, dz)) return true;
    var swim = CellCode.swims(here) || footing.swims(x + dx, y, z + dz);
    moves.to(x + dx, y, z + dz);
    by(swim ? Hop.SWIM : Hop.WALK, swim ? TraversalCosts.swim(dx, 0, dz) : walk(diagonal), 0);
    return true;
  }

  private static float walk(boolean diagonal) {
    return diagonal ? NavGraph.DIAGONAL_COST : NavGraph.WALK_COST;
  }

  /**
   * A jump onto the cell one up and across. The rise is measured between the actual feet heights,
   * so a body standing on a bottom slab beneath a full block faces a block and a half, which no
   * unboosted jump reaches; such a step is no edge at all (fjords: bots hopped at a slab for
   * minutes, peaking a few hundredths short of the ledge). A body in a vine or ladder climbs the
   * rest of the way instead (saigon: the vines beside the blue bomb's platform).
   */
  private boolean upwardStep(int dx, int dz) {
    var diagonal = dx != 0 && dz != 0;
    if (!footing.node(x + dx, y + 1, z + dz)
        || !footing.passable(x, y + 2, z)
        || (diagonal && !clearCorner(y + 1, dx, dz))) return false;
    if (CellCode.swims(here) || footing.swims(x + dx, y + 1, z + dz)) {
      moves.to(x + dx, y + 1, z + dz);
      by(Hop.SWIM, TraversalCosts.swim(dx, 1, dz), 0);
      return true;
    }
    var rise = 1 + 0.5 * (footing.halfOffset(x + dx, y + 1, z + dz) - footing.halfOffset(x, y, z));
    if (rise > NavGraph.MAX_JUMP_RISE && !CellCode.climbs(here)) return false;
    var walked = walksUp(dx, dz, rise);
    moves.to(x + dx, y + 1, z + dz);
    by(walked ? Hop.WALK : Hop.JUMP, walked ? walk(diagonal) : NavGraph.JUMP_COST, 0);
    return true;
  }

  /**
   * Whether a body walks up onto the cell {@code rise} above it, one across, in half steps a
   * vanilla body climbs without jumping: onto a bottom slab from level with its base, or up a stair
   * it enters by its lower half. Every stair step was a jump; a spotter hopped 122 times in a
   * minute and a half at a turn of hemispheres' tower stairs.
   */
  private boolean walksUp(int dx, int dz, double rise) {
    // A body on the lower half of the stair it stands on is half a block below its cell; it walks
    // up only across the stair's tall half (hemispheres: turning off a tower stair onto a slab).
    var standing = CellCode.halfSteps(footing.at(x, y - 1, z));
    if ((standing & StairQuarters.left(dx, dz)) != 0) return false;
    if (rise <= HALF_STEP + 1e-9) return (dx == 0 || dz == 0) || clearCorner(y, dx, dz);
    if (rise > 2 * HALF_STEP + 1e-9) return false;
    var entered = StairQuarters.entered(dx, dz);
    return entered != 0 && (CellCode.halfSteps(footing.at(x + dx, y, z + dz)) & entered) == entered;
  }

  private boolean fluidCorner(int dx, int dz) {
    return !(CellCode.swims(here) && footing.swims(x + dx, y, z + dz))
        || (footing.swims(x + dx, y, z) && footing.swims(x, y, z + dz));
  }

  private boolean clearCorner(int level, int dx, int dz) {
    return footing.fits(x + dx, level, z) && footing.fits(x, level, z + dz);
  }

  /** Falls down the column at {@code (toX, toZ)} to the first cell that stops a body. */
  private void descend(int toX, int toZ) {
    for (var below = y - 1; footing.passable(toX, below, toZ); below--) {
      if (footing.node(toX, below, toZ)) {
        fall(toX, below, toZ);
        return;
      }
    }
  }

  private void fall(int toX, int toY, int toZ) {
    var depth = Math.max(1, fallDepth(toX, toY, toZ));
    var damage = footing.cushions(toX, toY, toZ) ? 0 : TraversalCosts.fallDamage(depth, false);
    moves.to(toX, toY, toZ);
    if (CellCode.swims(here) && footing.swims(toX, toY, toZ))
      by(Hop.SWIM, TraversalCosts.swim(toX - x, toY - y, toZ - z), damage);
    else by(Hop.DROP, drop(depth), damage);
  }

  private static float drop(int depth) {
    return depth < DROPS.length ? DROPS[depth] : TraversalCosts.drop(depth);
  }

  private int fallDepth(int toX, int toY, int toZ) {
    var fall = y - toY + 0.5 * (footing.halfOffset(x, y, z) - footing.halfOffset(toX, toY, toZ));
    return Math.max(0, (int) Math.ceil(fall));
  }

  private void vertical() {
    if (CellCode.swims(here)) {
      swimVertical(1);
      swimVertical(-1);
    }
    climb(1);
    climb(-1);
  }

  private void swimVertical(int way) {
    var stop = footing.nextStop(x, y, z, way);
    if (stop == Footing.NONE) return;
    moves.to(x, stop, z);
    by(Hop.SWIM, TraversalCosts.swim(0, stop - y, 0), 0);
  }

  private void climb(int way) {
    if (!CellCode.climbs(here) && !CellCode.climbs(footing.at(x, y + way, z))) return;
    if (!footing.node(x, y + way, z)) return;
    moves.to(x, y + way, z);
    by(Hop.CLIMB, NavGraph.CLIMB_COST, 0);
  }

  private void leap(int toX, int toY, int toZ, int ticks) {
    var cushioned = footing.cushions(toX, toY, toZ);
    moves.to(toX, toY, toZ);
    by(Hop.LEAP, ticks, cushioned ? 0 : TraversalCosts.fallDamage(fallDepth(toX, toY, toZ), true));
  }

  private void by(Hop hop, float cost, int damage) {
    var last = moves.count();
    var webbed = webbed(moves.x(last), moves.y(last), moves.z(last));
    moves.by(hop, webbed ? cost * COBWEB_SLOWDOWN : cost, damage);
  }

  /**
   * Whether a body on its way to a cell has a cobweb about it: at either end, at its feet or its
   * head, or anywhere down the column it falls through. A tracker stood in one on warzone for 21
   * seconds; the graph had walked it through as open air.
   */
  private boolean webbed(int toX, int toY, int toZ) {
    if (slowed || slowsBody(toX, toY, toZ)) return true;
    for (var level = toY + 2; level <= y + 1; level++) if (slows(toX, level, toZ)) return true;
    return false;
  }

  private boolean slowsBody(int atX, int atY, int atZ) {
    return slows(atX, atY, atZ) || slows(atX, atY + 1, atZ);
  }

  private boolean slows(int atX, int atY, int atZ) {
    return (footing.at(atX, atY, atZ) & CellCode.SLOW) != 0;
  }
}
