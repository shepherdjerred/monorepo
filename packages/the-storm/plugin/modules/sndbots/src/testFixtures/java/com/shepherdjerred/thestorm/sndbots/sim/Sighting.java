package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.UUID;

/** A fighter of a {@link SimBattle} as it is now. */
public record Sighting(UUID id, String side, Stance stance, Condition condition) {

  /** Where it stands and which way it faces. */
  public record Stance(Vec3 pos, double yaw) {}

  /**
   * How it fares.
   *
   * @param posted whether it means to keep the position it was given, which it paces about, rather
   *     than to get there
   */
  public record Condition(boolean alive, double health, Activity activity, boolean posted) {}

  /** What a fighter is at. */
  public enum Activity {
    MOVING,
    HOLDING,
    FIGHTING,
    STUCK
  }

  static Sighting of(SimFighter fighter) {
    var body = fighter.body;
    return new Sighting(
        fighter.uuid,
        fighter.side,
        new Stance(body.pos, body.look.yaw()),
        new Condition(body.alive, body.health, fighter.activity(), fighter.posted()));
  }

  public boolean alive() {
    return condition.alive();
  }

  public boolean stuck() {
    return condition.alive() && condition.activity() == Activity.STUCK;
  }
}
