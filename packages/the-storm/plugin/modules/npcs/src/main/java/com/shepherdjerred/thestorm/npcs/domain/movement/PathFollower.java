package com.shepherdjerred.thestorm.npcs.domain.movement;

import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.brain.NpcBrain;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.movement.Walker.Phase;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import java.util.ArrayList;
import java.util.List;
import java.util.random.RandomGenerator;

/**
 * Walks NPCs to where their {@link Intent} wants them, one tick at a time.
 *
 * <p>An NPC first asks the navigator for a path ({@link Phase.Planning}), then steps along its
 * waypoints at {@link MovementSettings#speed()} ({@link Phase.Following}), then rests ({@link
 * Phase.Resting}). A missing, short, or stalled path gets a bounded number of retries. When those
 * run out the NPC pauses where it is, then goes on to the next patrol stop or retries its activity.
 *
 * <p>Randomness (wander points and pauses) comes from the injected generator, so a seeded one
 * replays exactly.
 */
public final class PathFollower {

  /** How far above the feet the eyes are, for looking at players. */
  static final double EYE_HEIGHT = 1.62;

  /** Turns smaller than this, in degrees, are not worth sending. */
  static final float MIN_TURN = 2;

  private static final double PROGRESS_EPSILON = 0.05;

  private final MovementSettings settings;
  private final RandomGenerator random;
  private final boolean guard;

  public PathFollower(MovementSettings settings, RandomGenerator random) {
    this(settings, random, false);
  }

  private PathFollower(MovementSettings settings, RandomGenerator random, boolean guard) {
    this.settings = settings;
    this.random = random;
    this.guard = guard;
  }

  public PathFollower forWatch() {
    return new PathFollower(settings, random, true);
  }

  /** Where an NPC stands and which way it faces. */
  public record At(Vec3 position, Rotation facing) {}

  /** The result of a tick: the next state and what to do to the entity, in order. */
  public record Tick(Walker walker, List<Move> moves) {

    public Tick {
      moves = List.copyOf(moves);
    }

    /** This tick with {@code first} done before its own moves. */
    Tick after(List<Move> first) {
      var all = new ArrayList<>(first);
      all.addAll(moves);
      return new Tick(walker, all);
    }
  }

  /** Starts {@code intent} from {@code at}. */
  public Tick start(Intent intent, At at, long now) {
    return depart(intent, closestStop(intent, at.position()), at, now);
  }

  /** Continues the same leg after the adapter stopped navigation for an interruption. */
  public Tick resume(Walker walker, Intent intent, At at, long now) {
    return walker.intent().equals(intent)
        ? depart(intent, walker.stop(), at, now)
        : start(intent, at, now);
  }

  private static int closestStop(Intent intent, Vec3 position) {
    if (!(intent instanceof Intent.Patrol(var route))) {
      return 0;
    }
    var closest = 0;
    for (var stop = 1; stop < route.size(); stop++) {
      if (position.distance(route.get(stop).position())
          < position.distance(route.get(closest).position())) {
        closest = stop;
      }
    }
    return closest;
  }

  /** Switches to {@code intent} if it differs from the current one; otherwise changes nothing. */
  public Tick retarget(Walker walker, Intent intent, At at, long now) {
    if (walker.intent().equals(intent)) {
      return new Tick(walker, List.of());
    }
    var release =
        walker.pathTarget().isPresent()
            ? List.<Move>of(new Move.ReleaseNavigator())
            : List.<Move>of();
    return start(intent, at, now).after(release);
  }

  /**
   * Turns an NPC standing at {@code at} to face eyes at {@code listener}, such as a player talking
   * to it; empty when it already does.
   */
  public static List<Move> face(At at, Vec3 listener) {
    var wanted = Rotation.looking(at.position().plus(new Vec3(0, EYE_HEIGHT, 0)), listener);
    return wanted.differenceTo(at.facing()) < MIN_TURN ? List.of() : List.of(new Move.Face(wanted));
  }

  /** Advances {@code walker} by one tick. */
  public Tick tick(Walker walker, Observation seen) {
    return switch (walker.phase()) {
      case Phase.Resting(var until) -> rest(walker, until, seen);
      case Phase.Blocked(var until) ->
          seen.tick() >= until ? nextLeg(walker, seen) : new Tick(walker, List.of());
      case Phase.Planning planning -> plan(walker, planning, seen);
      case Phase.Following following -> follow(walker, following, seen);
    };
  }

  private Tick rest(Walker walker, long until, Observation seen) {
    if (seen.tick() >= until) {
      return nextLeg(walker, seen);
    }
    if (walker.intent() instanceof Intent.Sleep) {
      return new Tick(walker, List.of());
    }
    var wanted =
        seen.watcher()
            .map(eyes -> Rotation.looking(seen.position().plus(new Vec3(0, EYE_HEIGHT, 0)), eyes))
            .orElseGet(() -> restFacing(walker.intent(), seen.facing()));
    if (wanted.differenceTo(seen.facing()) < MIN_TURN) {
      return new Tick(walker, List.of());
    }
    return new Tick(walker, List.of(new Move.Face(wanted)));
  }

  private Tick nextLeg(Walker walker, Observation seen) {
    var stop =
        walker.intent() instanceof Intent.Patrol(var route)
            ? (walker.stop() + 1) % route.size()
            : 0;
    return depart(walker.intent(), stop, new At(seen.position(), seen.facing()), seen.tick());
  }

  private Tick plan(Walker walker, Phase.Planning planning, Observation seen) {
    var path = seen.path().filter(found -> !found.waypoints().isEmpty());
    if (path.isPresent()) {
      var waypoints = path.get().waypoints();
      var following =
          new Phase.Following(
              planning.target(), waypoints, 0, seen.position(), seen.tick(), planning.replans());
      return follow(new Walker(walker.intent(), walker.stop(), following), following, seen)
          .after(List.of(new Move.ReleaseNavigator()));
    }
    if (planning.attempts() + 1 >= settings.pathAttempts()) {
      return retry(walker, planning.target(), planning.replans(), seen)
          .after(List.of(new Move.ReleaseNavigator()));
    }
    var waiting =
        new Phase.Planning(planning.target(), planning.attempts() + 1, planning.replans());
    return new Tick(new Walker(walker.intent(), walker.stop(), waiting), List.of());
  }

  private Tick follow(Walker walker, Phase.Following following, Observation seen) {
    var waypoint = following.waypoints().get(following.next());
    var distance = seen.position().distance(waypoint);
    var facing = Rotation.heading(seen.position(), waypoint, seen.facing());
    if (distance <= settings.speed()) {
      return reachWaypoint(walker, following, seen, new Move.Step(waypoint, facing));
    }
    var progressed = seen.position().distance(following.lastProgress()) >= PROGRESS_EPSILON;
    if (!progressed && seen.tick() - following.progressAt() >= settings.stuckTicks()) {
      return retry(walker, following.target(), following.replans(), seen)
          .after(List.of(new Move.ReleaseNavigator()));
    }
    var next =
        new Phase.Following(
            following.target(),
            following.waypoints(),
            following.next(),
            progressed ? seen.position() : following.lastProgress(),
            progressed ? seen.tick() : following.progressAt(),
            following.replans());
    var step = new Move.Step(seen.position().towards(waypoint, settings.speed()), facing);
    return new Tick(new Walker(walker.intent(), walker.stop(), next), List.of(step));
  }

  private Tick reachWaypoint(
      Walker walker, Phase.Following following, Observation seen, Move.Step step) {
    var reached = following.next() + 1;
    if (reached < following.waypoints().size()) {
      var next =
          new Phase.Following(
              following.target(),
              following.waypoints(),
              reached,
              step.to(),
              seen.tick(),
              following.replans());
      return new Tick(new Walker(walker.intent(), walker.stop(), next), List.of(step));
    }
    if (step.to().distance(following.target()) <= settings.arriveDistance()) {
      return arrive(walker.intent(), walker.stop(), step.facing(), seen.tick())
          .after(List.of(step));
    }
    return retry(walker, following.target(), following.replans(), seen).after(List.of(step));
  }

  private Tick retry(Walker walker, Vec3 target, int replans, Observation seen) {
    if (replans < settings.maxReplans()) {
      var replanning = new Phase.Planning(target, 0, replans + 1);
      return new Tick(new Walker(walker.intent(), walker.stop(), replanning), List.of());
    }
    var pause =
        switch (walker.intent()) {
          case Intent.Pursue _, Intent.Flee _ -> 1;
          default -> Math.max(1, dwell(walker.intent()));
        };
    var blocked = new Phase.Blocked(seen.tick() + pause);
    return new Tick(
        new Walker(walker.intent(), walker.stop(), blocked),
        List.of(new Move.Settle(seen.facing(), NpcPose.STANDING)));
  }

  private Tick depart(Intent intent, int stop, At at, long now) {
    var target = destination(intent, stop);
    if (at.position().distance(target) <= settings.arriveDistance()) {
      return arrive(intent, stop, at.facing(), now);
    }
    return new Tick(
        new Walker(intent, stop, new Phase.Planning(target, 0, 0)),
        List.of(new Move.Settle(at.facing(), NpcPose.STANDING)));
  }

  private Tick arrive(Intent intent, int stop, Rotation facing, long now) {
    var until =
        switch (intent) {
          case Intent.Stand _, Intent.Sleep _ -> Long.MAX_VALUE;
          case Intent.Wander _, Intent.Patrol _ -> now + dwell(intent);
          case Intent.Pursue _, Intent.Flee _ -> now + 1;
        };
    return new Tick(
        new Walker(intent, stop, new Phase.Resting(until)),
        List.of(new Move.Settle(restFacing(intent, facing), NpcBrain.restingPose(intent))));
  }

  private long dwell(Intent intent) {
    if (guard && intent instanceof Intent.Patrol) {
      return random.nextLong(
          settings.guardPatrolDwellMinTicks(), (long) settings.guardPatrolDwellMaxTicks() + 1);
    }
    return random.nextLong(settings.dwellMinTicks(), (long) settings.dwellMaxTicks() + 1);
  }

  private Vec3 destination(Intent intent, int stop) {
    return switch (intent) {
      case Intent.Stand(var spot, var _) -> spot.position();
      case Intent.Pursue(var target) -> target.position();
      case Intent.Flee(var target) -> target.position();
      case Intent.Sleep(var bed) -> bed.position();
      case Intent.Patrol(var route) -> route.get(stop).position();
      case Intent.Wander(var center, var radius) -> {
        // Uniform over the disc: the square root keeps points from bunching at the center.
        var angle = random.nextDouble() * 2 * Math.PI;
        var distance = Math.sqrt(random.nextDouble()) * radius;
        yield center
            .position()
            .plus(new Vec3(Math.cos(angle) * distance, 0, Math.sin(angle) * distance));
      }
    };
  }

  private static Rotation restFacing(Intent intent, Rotation current) {
    return switch (intent) {
      case Intent.Stand(var spot, var _) -> spot.rotation();
      case Intent.Sleep(var bed) -> bed.rotation();
      case Intent.Wander _, Intent.Patrol _ -> current;
      case Intent.Pursue(var target) -> target.rotation();
      case Intent.Flee(var target) -> target.rotation();
    };
  }
}
