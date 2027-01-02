package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;

/**
 * Finds an automaton a way it has to dig or build, and only when there is none on foot. That a
 * search found none does not show it, as it may have stopped short: this looks at everywhere the
 * automaton can get to, however far.
 */
final class Breakout {
  /** How long to believe that there is a way on foot which no search has found yet. */
  private static final long TRUST_TICKS = 200;

  /** How long to leave it after finding no way even by digging. */
  private static final long FUTILE_TICKS = 60;

  /** How soon to ask again when there was no time to find out. */
  private static final long RESPITE_TICKS = 5;

  /** How soon a bot looks again at a way out that a friend is digging. */
  private static final long TURN_TICKS = 20;

  /** How much longer than it should a friend's digging may take before another starts as well. */
  private static final long GRACE_TICKS = 200;

  private static final int SLOWLY = 2;

  /** An end that has moved further than this is another, about which nothing was found out. */
  private static final double SAME_END = 2;

  private static final int DEEP = 5;

  /** Nowhere is the goal, so that a flood goes everywhere. */
  private static final Goal.Place NOWHERE = (x, y, z) -> false;

  /** Whether there is a way on foot. */
  enum OnFoot {
    YES,
    NO,
    /** There was no time to find out. */
    UNKNOWN
  }

  private final Pilot.Chartroom charts;
  private Optional<Reach> around = Optional.empty();
  private long notBefore;
  private boolean pending;
  private boolean shut;
  private boolean opened;
  private boolean able;
  private Vec3 aimed = Vec3.ZERO;
  private Optional<Turn> turn = Optional.empty();

  /** Its claim to the way it is digging, and until when. */
  private record Turn(Claim claim, long until) {}

  Breakout(Pilot.Chartroom charts) {
    this.charts = charts;
  }

  /** Whether it is time to ask again what there was no time for. */
  boolean pending(long tick) {
    return pending && tick >= notBefore;
  }

  void rest() {
    notBefore = 0;
    pending = false;
    shut = false;
    around = Optional.empty();
    turn = Optional.empty();
  }

  /**
   * Whether the way it is digging is still its to dig. While it was fighting, or if it has taken
   * far too long, a friend may have begun on one.
   */
  boolean keepsTurn(long tick) {
    return turn.filter(mine -> charts.claim(mine.claim(), tick, mine.until())).isPresent();
  }

  /** Whether a way on foot has opened since it was last asked about here; says so once. */
  boolean opens() {
    var now = opened;
    opened = false;
    return now;
  }

  /** Whether it is known already, without looking, that there is no way on foot. */
  boolean atALoss(SearchRequest request, Pilot.Scene scene) {
    return charts.cutOff(scene, request).isPresent();
  }

  /**
   * Whether the goal of {@code request}, which says how much harm the body puts up with, can be
   * walked to.
   */
  OnFoot onFoot(SearchRequest request, Pilot.Scene scene) {
    var goal = request.journey().goal();
    var harm = request.abilities().injury().most();
    around =
        around
            .filter(reach -> reach.speaksFor(request.journey().from(), harm))
            .filter(reach -> reach.holds(scene.blocks()) && !reach.leadsTo(goal))
            .or(() -> charts.reach(scene, request));
    return around.map(reach -> reach.met() ? OnFoot.YES : OnFoot.NO).orElse(OnFoot.UNKNOWN);
  }

  /**
   * A way to the end of {@code aim}, or to somewhere that can be walked to from there; empty if the
   * body can walk, may not work, has no such way or had better wait for a friend's.
   *
   * @param request what it would ask for on foot
   */
  Optional<Answer> way(Aim aim, SearchRequest request, Pilot.Scene scene) {
    var tools = scene.hands().work().get();
    // What was found out for somewhere it may not dig to says nothing of its post.
    if (able != tools.isPresent() || (able && elsewhere(aim))) notBefore = scene.tick();
    able = tools.isPresent();
    if (scene.tick() < notBefore) return Optional.empty();
    aimed = aim.cell().feet();
    pending = false;
    var onFoot = onFoot(request, scene);
    if (onFoot == OnFoot.YES) {
      opened = shut;
      shut = false;
      notBefore = scene.tick() + TRUST_TICKS;
      return Optional.empty();
    }
    if (onFoot == OnFoot.UNKNOWN) return later(scene, RESPITE_TICKS);
    shut = true;
    if (tools.isEmpty()) return Optional.empty();
    var home = home(aim, scene);
    if (home.isEmpty()) return later(scene, RESPITE_TICKS);
    var claim = new Claim(scene.self(), around.orElseThrow(), home.orElseThrow(), aim.cell());
    if (charts.taken(claim, scene.tick())) return later(scene, TURN_TICKS);
    if (!charts.large(scene.tick())) return later(scene, RESPITE_TICKS);
    var abilities = request.abilities().with(() -> tools);
    var asked =
        SearchRequest.of(request.journey().from(), beyond(aim, claim))
            .withBudget(DEEP * SearchRequest.ORDINARY_BUDGET)
            .with(abilities)
            .with(request.tolls());
    var found = charts.find(scene.blocks(), asked);
    // Blocks put down on a way that may lead nowhere would be gone when they are needed.
    if (!found.complete()) {
      notBefore = scene.tick() + FUTILE_TICKS;
      return Optional.empty();
    }
    var until = scene.tick() + GRACE_TICKS + SLOWLY * (long) Math.ceil(found.ticks());
    turn = Optional.of(new Turn(claim, until));
    return keepsTurn(scene.tick())
        ? Optional.of(new Answer(found, abilities))
        : later(scene, TURN_TICKS);
  }

  private boolean elsewhere(Aim aim) {
    return aim.cell().feet().distance(aimed) > SAME_END;
  }

  private Optional<Answer> later(Pilot.Scene scene, long ticks) {
    pending = true;
    notBefore = scene.tick() + ticks;
    return Optional.empty();
  }

  /** Everywhere that can be walked to from the end; empty if there was no time to find out. */
  private Optional<Reach> home(Aim aim, Pilot.Scene scene) {
    var cell = aim.cell();
    return charts.reach(scene, SearchRequest.of(cell.feet(), Goal.in(cell, cell, NOWHERE)));
  }

  /** Somewhere that can be walked to from the end but not from here. */
  private static Goal beyond(Aim aim, Claim claim) {
    var home = claim.beyond();
    var here = claim.here();
    if (home.count() == 0) return aim.goal();
    return new Goal() {
      @Override
      public boolean reached(int x, int y, int z) {
        return home.contains(x, y, z) && !here.contains(x, y, z);
      }

      @Override
      public double remaining(int x, int y, int z, Pace pace) {
        return aim.goal().remaining(x, y, z, pace);
      }

      @Override
      public double apart(int x, int y, int z) {
        return aim.goal().apart(x, y, z);
      }
    };
  }
}
