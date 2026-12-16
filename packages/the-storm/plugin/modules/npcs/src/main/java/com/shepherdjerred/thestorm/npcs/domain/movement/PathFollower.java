package com.shepherdjerred.thestorm.npcs.domain.movement;

import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.brain.NpcBrain;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.movement.Walker.Phase;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import java.util.ArrayList;
import java.util.List;
import java.util.random.RandomGenerator;

/**
 * Schedules trips and observes the navigator walking them. A blocked trip waits where it ended and
 * retries the destination, or advances to the next patrol stop for Watch guards. Only physical
 * arrival advances a civilian patrol or settles into a pose.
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
    var release = walker.moving() ? List.<Move>of(new Move.ReleaseNavigator()) : List.<Move>of();
    return start(intent, at, now).after(release);
  }

  /** Pauses an active trip and keeps its destination for when walking can resume. */
  public static Tick pause(Walker walker, long now) {
    return walker
        .pathTarget()
        .map(target -> waitAt(walker, new Phase.Retrying(target, now)))
        .orElseGet(() -> new Tick(walker, List.of()));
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
      case Phase.Retrying(var target, var at, var attempt) ->
          seen.tick() < at
              ? new Tick(walker, List.of())
              : request(
                  walker.intent(),
                  walker.stop(),
                  planning(target, seen.position(), seen.tick(), attempt));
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
    var travel = seen.travel();
    // Citizens' direct movement has no path nodes. Observed progress still starts the walk.
    if (travel == Travel.PLANNING
        && progressed(seen, planning.target(), planning.startDistance())) {
      travel = Travel.WALKING;
    }
    return switch (travel) {
      case ARRIVED -> finish(walker, seen);
      case WALKING ->
          new Tick(
              new Walker(
                  walker.intent(),
                  walker.stop(),
                  new Phase.Following(
                      planning.target(), planning.startDistance(), planning.replans())),
              List.of());
      case STOPPED -> retry(walker, planning.target(), seen.tick(), planning.replans());
      case PLANNING ->
          seen.tick() < planning.deadline()
              ? new Tick(walker, List.of())
              : retry(walker, planning.target(), seen.tick(), planning.replans());
    };
  }

  private Tick follow(Walker walker, Phase.Following following, Observation seen) {
    if (seen.travel() == Travel.ARRIVED) return finish(walker, seen);
    if (seen.travel() != Travel.STOPPED) return new Tick(walker, List.of());
    var target = following.target();
    return progressed(seen, target, following.startDistance())
            && following.replans() < settings.maxReplans()
        ? request(
            walker.intent(),
            walker.stop(),
            planning(target, seen.position(), seen.tick(), following.replans() + 1))
        : retry(walker, target, seen.tick(), following.replans());
  }

  private static boolean progressed(Observation seen, Vec3 target, double startDistance) {
    return seen.position().distance(target) < startDistance - PROGRESS_EPSILON;
  }

  private Tick finish(Walker walker, Observation seen) {
    return arrive(walker.intent(), walker.stop(), seen.facing(), seen.tick())
        .after(List.of(new Move.ReleaseNavigator()));
  }

  private Tick retry(Walker walker, Vec3 target, long now, int attempt) {
    var pause = Math.max(1, settings.dwellMinTicks());
    // A random point can be unusable terrain. Choose a new one after the pause.
    if (walker.intent() instanceof Intent.Wander) {
      return waitAt(walker, new Phase.Resting(now + pause));
    }
    if (guard && walker.intent() instanceof Intent.Patrol) {
      if (attempt < settings.maxReplans()) {
        return waitAt(walker, new Phase.Retrying(target, now + pause, attempt + 1));
      }
      return waitAt(walker, new Phase.Blocked(now + Math.max(1, dwell(walker.intent()))));
    }
    return waitAt(walker, new Phase.Retrying(target, now + pause));
  }

  private static Tick waitAt(Walker walker, Phase phase) {
    return new Tick(
        new Walker(walker.intent(), walker.stop(), phase), List.of(new Move.ReleaseNavigator()));
  }

  private Tick depart(Intent intent, int stop, At at, long now) {
    var target = destination(intent, stop);
    if (at.position().distance(target) <= settings.arriveDistance()) {
      return arrive(intent, stop, at.facing(), now);
    }
    return request(intent, stop, planning(target, at.position(), now, 0))
        .after(List.of(new Move.Settle(at.facing(), NpcPose.STANDING)));
  }

  private Phase.Planning planning(Vec3 target, Vec3 position, long now, int replans) {
    return new Phase.Planning(
        target, now + settings.pathAttempts(), position.distance(target), replans);
  }

  private static Tick request(Intent intent, int stop, Phase.Planning phase) {
    var authored =
        intent instanceof Intent.Stand
            || intent instanceof Intent.Sleep
            || intent instanceof Intent.Patrol;
    return new Tick(
        new Walker(intent, stop, phase), List.of(new Move.Navigate(phase.target(), authored)));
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
