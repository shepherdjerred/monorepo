package com.shepherdjerred.thestorm.sndbots.domain.world;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.RouteResult;
import java.util.List;
import java.util.Optional;

/**
 * What one bot has decided to do, produced by the think step a few times a second and followed by
 * the reflex layer every tick.
 *
 * @param bot who decided
 * @param option the chosen option
 * @param target who to fight, if anyone
 * @param waypoints the path to follow, nearest first; empty to stay put
 * @param stance how to move and fight on the way
 * @param bomb a bomb to click when adjacent, for arming, helping or defusing
 * @param watch a point to keep looking at when there is no target
 * @param ability a kit ability to trigger now
 * @param planLabel a short human-readable label of the plan step, for traces and debug HUDs
 * @param snapshotTick the tick of the snapshot this was decided from
 * @param lifeEpoch how many times this bot has (re)spawned; stale decisions are dropped
 * @param routeFailure why the requested route could not be followed, rather than arrival
 */
public record Decision(
    CombatantId bot,
    Option option,
    Optional<CombatantId> target,
    List<Waypoint> waypoints,
    Stance stance,
    Optional<BombId> bomb,
    Optional<Vec3> watch,
    Optional<String> ability,
    String planLabel,
    long snapshotTick,
    int lifeEpoch,
    Optional<RouteResult.Unreachable> routeFailure) {

  public Decision {
    waypoints = List.copyOf(waypoints);
    if (planLabel.isBlank()) {
      throw new IllegalArgumentException("plan label must not be blank");
    }
    if (snapshotTick < 0 || lifeEpoch < 0) {
      throw new IllegalArgumentException("ticks and epochs must not be negative");
    }
    if (routeFailure.isPresent() && !waypoints.isEmpty()) {
      throw new IllegalArgumentException("an unreachable route cannot carry waypoints");
    }
  }

  /** A decision to stand still and do nothing. */
  public static Decision idle(CombatantId bot, long tick, int lifeEpoch) {
    return new Decision(
        bot,
        Option.HOLD_ANGLE,
        Optional.empty(),
        List.of(),
        Stance.CAUTIOUS,
        Optional.empty(),
        Optional.empty(),
        Optional.empty(),
        "idle",
        tick,
        lifeEpoch,
        java.util.Optional.empty());
  }

  public Decision withWaypoints(List<Waypoint> newWaypoints) {
    return newWaypoints.isEmpty() && routeFailure.isPresent() ? this : going(newWaypoints);
  }

  /** The same decision going by {@code way}; with nothing in it, the bot is where it was sent. */
  public Decision going(List<Waypoint> way) {
    return new Decision(
        bot,
        option,
        target,
        way,
        stance,
        bomb,
        watch,
        ability,
        planLabel,
        snapshotTick,
        lifeEpoch,
        Optional.empty());
  }

  /** The same for a bot that stays where it is and minds nobody, as it has work to do there. */
  public Decision undistracted() {
    return new Decision(
        bot,
        option,
        Optional.empty(),
        List.of(),
        stance,
        Optional.empty(),
        Optional.empty(),
        Optional.empty(),
        planLabel,
        snapshotTick,
        lifeEpoch,
        Optional.empty());
  }
}
