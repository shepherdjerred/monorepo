package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.map.LeapBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.TraversalCosts;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;

/** How fast a body takes each kind of step, and the least any way of going so far can take. */
public final class Pace {
  private static final float DIAGONAL = 1.4142f;
  private static final int DEEPEST = 384;

  /** Ticks to get a run-up and turn into a leap: back two blocks, and the same again forward. */
  public static final float LEAP_PREPARATION =
      (float) (2 * LeapBounds.RUN_UP / MovementMotor.SPRINT_SPEED + 6);

  /** Walking, with leaps where they are quicker counting the run-up. */
  public static final Pace WALKING = new Pace(false, true, LEAP_PREPARATION);

  public static final Pace SPRINTING = new Pace(true, true, LEAP_PREPARATION);

  private final boolean leaps;
  private final float leapPreparation;
  private final float walking;
  private final float across;
  private final float down;

  /**
   * A pace of one's own.
   *
   * @param sprints whether level ground is covered at a sprint
   * @param leaps whether the body may sprint leap at all
   * @param leapPreparation ticks added to every leap
   */
  public Pace(boolean sprints, boolean leaps, float leapPreparation) {
    if (!(leapPreparation >= 0)) throw new IllegalArgumentException("negative leap preparation");
    this.leaps = leaps;
    this.leapPreparation = leapPreparation;
    walking = sprints ? (float) (MovementMotor.WALK_SPEED / MovementMotor.SPRINT_SPEED) : 1;
    var walk = NavGraph.WALK_COST * walking;
    across = leaps ? Math.min(walk, LeapBounds.fewestTicksPerBlock(leapPreparation)) : walk;
    down = TraversalCosts.drop(DEEPEST) / (DEEPEST + 1);
  }

  public boolean leaps() {
    return leaps;
  }

  float leapPreparation() {
    return leapPreparation;
  }

  /** How much of its ordinary time a walked step takes this body. */
  float walking() {
    return walking;
  }

  /** Ticks one of the movement rules' steps takes this body. */
  float ticks(Moves moves, int move) {
    var cost = moves.cost(move);
    var hop = moves.hop(move);
    if (hop == Hop.WALK) return cost * walking;
    if (hop == Hop.DROP) return cost - NavGraph.WALK_COST * (1 - walking);
    return hop == Hop.LEAP ? cost + leapPreparation : cost;
  }

  /** The fewest ticks any steps that far apart can take. Never more than the truth. */
  public double fewest(int dx, int dy, int dz) {
    var wide = Math.max(Math.abs(dx), Math.abs(dz));
    var narrow = Math.min(Math.abs(dx), Math.abs(dz));
    var level = (wide - narrow + narrow * DIAGONAL) * across;
    return Math.max(level, dy > 0 ? dy * NavGraph.WALK_COST * walking : -dy * down);
  }
}
