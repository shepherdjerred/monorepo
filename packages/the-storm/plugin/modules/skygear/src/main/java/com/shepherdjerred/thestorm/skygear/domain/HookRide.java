package com.shepherdjerred.thestorm.skygear.domain;

/**
 * One pull of a grappling hook, a tick at a time. The speed is steady rather than one strong tug
 * (the Grappler's hook in Search and Destroy), because 48 blocks is too far for a tug.
 */
public final class HookRide {

  /** Ticks without getting closer before the rope gives up. */
  static final int STUCK_TICKS = 12;

  private static final double PROGRESS = 0.05;

  /** What the rope does this tick. */
  public sealed interface Step {
    /** Moves the player at {@code velocity}, in blocks a tick. */
    record Pull(Vec velocity) implements Step {}

    /** Lets go, leaving the player with {@code velocity}. */
    record Arrive(Vec velocity) implements Step {}

    /** Lets go and leaves the player's movement alone. */
    record LetGo() implements Step {}
  }

  private final Vec target;
  private final GearConfig.Pull pull;
  private final long mostTicks;
  private double nearest = Double.MAX_VALUE;
  private int stuck;
  private int ticks;

  public HookRide(Vec target, GearConfig.Pull pull) {
    this.target = target;
    this.pull = pull;
    this.mostTicks = pull.longest().toMillis() / 50;
  }

  /** The next step for a player whose feet are at {@code feet}. */
  public Step next(Vec feet, boolean sneaking) {
    var gap = target.minus(feet);
    var distance = gap.length();
    if (sneaking) {
      return new Step.LetGo();
    }
    if (distance <= pull.arrive()) {
      // A small hop sets the player on the block instead of against its side.
      return new Step.Arrive(new Vec(gap.x() * 0.2, 0.25, gap.z() * 0.2));
    }
    stuck = distance < nearest - PROGRESS ? 0 : stuck + 1;
    nearest = Math.min(nearest, distance);
    ticks++;
    if (stuck > STUCK_TICKS || ticks > mostTicks) {
      return new Step.LetGo();
    }
    return new Step.Pull(gap.times(Math.min(pull.speed(), distance) / distance));
  }
}
