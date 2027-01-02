package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;

/**
 * Takes one automaton where it is sent over the blocks as they are now. It keeps its path from one
 * thought to the next, and plans again only when that path has stopped being good: the ground ahead
 * has changed, the body is off it or getting nowhere, the errand has changed or the path runs out.
 * Not for two threads at once.
 */
public final class Pilot {
  /** How often a path may be planned again when nothing is wrong with the one there is. */
  private static final long PATIENCE_TICKS = 20;

  /** How often when the body cannot go on by the one there is. */
  private static final long HASTE_TICKS = 5;

  /** An errand that has moved less than this is the same one. */
  private static final double SAME_ERRAND = 2;

  /** Closer than this to where it is going, a path follows a moving errand at once. */
  private static final double CLOSE = 12;

  private static final int STEPS_CHECKED = 8;
  private static final int STEPS_LEFT = 6;

  /** A body that gets no further than this in so long is getting nowhere. */
  private static final double PROGRESS = 1;

  private static final long BOGGED_TICKS = 30;

  private static final int DEEP = 5;
  private static final float WHIM = 0.1f;
  private static final float TRAIL = 0.05f;

  /** The most health the falls of one way may cost, and the least they must leave. */
  private static final int MOST_INJURY = 4;

  private static final int HEALTH_KEPT = 8;

  /** How many ticks' walk it is worth to save one health. */
  private static final float TICKS_PER_HEALTH = 20;

  /** What planning is done with and what it has come to, shared by all the automatons. */
  public interface Chartroom {
    /** Whether one more large search may be made in the thinking of {@code tick}. */
    boolean large(long tick);

    LivePath find(BlockView blocks, SearchRequest request);

    Recheck recheck(BlockView blocks, ShortRange.Ahead ahead);

    /**
     * How far it is to {@code end} by a map of the whole field, if there is one and time to look.
     * It may be out of date, so it says where to look first and no more.
     */
    default Optional<Goal.Guide> guide(Vec3 end, long tick) {
      return Optional.empty();
    }
  }

  /**
   * An automaton's situation.
   *
   * @param self its body
   * @param tick now
   * @param blocks the ground now
   * @param fighting whether it may be standing where it is to fight
   */
  public record Scene(CombatantView self, long tick, BlockView blocks, boolean fighting) {}

  private final long id;
  private final Chartroom charts;
  private final Mires mires = new Mires();
  private final Bearings bearings;
  private Optional<Course> course = Optional.empty();
  private Vec3 anchor = Vec3.ZERO;
  private long anchored = -1;
  private long tried = Long.MIN_VALUE / 2;
  private boolean bogged;
  private boolean hopeless;
  private Optional<Loss> loss = Optional.empty();

  public Pilot(long id, Chartroom charts) {
    this.id = id;
    this.charts = charts;
    bearings = new Bearings(charts);
  }

  /** Forgets the path: the automaton is not being sent anywhere. */
  public void rest() {
    hopeless = false;
    course = Optional.empty();
    bearings.rest();
    anchored = -1;
  }

  /**
   * The way on for {@code errand}, nearest first: nothing in it once the automaton is there, and
   * empty when no way was found. One that can get no nearer is there already.
   */
  public Optional<List<Waypoint>> lead(Errand errand, Scene scene) {
    course = course.map(now -> now.behind(scene.self()));
    watch(scene);
    if (due(errand, scene)) plan(errand, scene);
    return course.map(Course::waypoints);
  }

  /**
   * Whether {@code errand} is known to be out of reach on foot: everywhere the body can get to has
   * been looked at, and it is not there. A search that stopped short is not enough.
   */
  public boolean atALoss(Errand errand, Scene scene) {
    return loss.filter(known -> known.holds(errand.end(), scene)).isPresent();
  }

  /** Notices a body getting nowhere, and holds it against the step it is at. */
  private void watch(Scene scene) {
    var at = scene.self().pos();
    bogged = false;
    var still = anchored >= 0 && at.distance(anchor) <= PROGRESS;
    if (!still || scene.fighting() || course.filter(now -> !now.steps().isEmpty()).isEmpty()) {
      anchor = at;
      anchored = scene.tick();
      return;
    }
    if (scene.tick() - anchored < BOGGED_TICKS) return;
    bogged = true;
    anchored = scene.tick();
    mires.add(course.orElseThrow().steps().getFirst().cell(), scene.tick());
  }

  private boolean due(Errand errand, Scene scene) {
    var since = scene.tick() - tried;
    if (course.isEmpty()) return !hopeless || since >= PATIENCE_TICKS;
    var now = course.orElseThrow();
    if (since < HASTE_TICKS) return false;
    if (bogged) return true;
    if (flying(scene)) return false;
    if (bearings.due(scene)) return true;
    if (now.astray(scene.self()) || broken(now, scene)) return true;
    var moved = now.errand().distance(errand.end()) > SAME_ERRAND;
    if (moved && scene.self().pos().distance(errand.end()) <= CLOSE) return true;
    return since >= PATIENCE_TICKS
        && (moved || (!now.log().whole() && now.steps().size() <= STEPS_LEFT));
  }

  /** In the air, where a body cannot change its mind. */
  private static boolean flying(Scene scene) {
    var shape = scene.blocks().shape(Starts.base(scene.self().pos()));
    return !scene.self().onGround() && !shape.swim() && !shape.climbable();
  }

  private boolean broken(Course now, Scene scene) {
    var next = now.steps().subList(0, Math.min(STEPS_CHECKED, now.steps().size()));
    if (next.isEmpty()) return false;
    var box = Stretch.around(now.from().cell(), next);
    if (!scene.blocks().changedSince(now.log().revision(), box.low(), box.high())) return false;
    var ahead = new ShortRange.Ahead(now.from().cell(), next, STEPS_CHECKED, now.log().abilities());
    return charts.recheck(scene.blocks(), ahead).verdict() == Recheck.Verdict.BLOCKED;
  }

  private void plan(Errand errand, Scene scene) {
    tried = scene.tick();
    var before = course;
    var trail = before.map(Course::steps).orElseGet(List::of);
    var verdict = Bearings.Verdict.AGAIN;
    while (verdict == Bearings.Verdict.AGAIN) {
      var answer = ask(request(errand, trail, scene), scene);
      verdict = bearings.learn(answer.path(), errand, scene);
      hopeless = answer.path().outcome() == LivePath.Outcome.NONE && !held(answer.path());
      var whole = verdict == Bearings.Verdict.WHOLE;
      course = hopeless ? Optional.empty() : Optional.of(course(answer, whole, errand, scene));
    }
    loss =
        Optional.of(new Loss(errand.end(), scene.tick(), scene.blocks().revision()))
            .filter(now -> bearings.atALoss() && !falls(errand, scene));
    if (before.isPresent() && course.isPresent() && !bogged) {
      var old = before.orElseThrow();
      var keep = old.outweighs(course.orElseThrow());
      if (keep && !old.astray(scene.self()) && !broken(old, scene)) course = before;
    }
  }

  /**
   * Whether the body is where it can best be, as everywhere it can get to has been looked at. The
   * map's way would only take it through a wall or off a roof.
   */
  private static boolean held(LivePath found) {
    return found.effort().shutIn() && found.effort().expanded() > 0;
  }

  private static Course course(Answer answer, boolean whole, Errand errand, Scene scene) {
    var feet = scene.self().pos();
    return new Course(
        new Course.Setting(Starts.base(feet), feet),
        answer.path().steps(),
        errand.end(),
        new Course.Log(scene.tick(), scene.blocks().revision(), whole, answer.abilities()));
  }

  private SearchRequest request(Errand errand, List<Step> trail, Scene scene) {
    return bearings
        .request(errand, abilities(scene.self()), scene)
        .with(
            new Tolls(
                mires.tolls(scene.tick()), new Tolls.Whim(id, WHIM), Tolls.Trail.of(trail, TRAIL)));
  }

  /** A way, and what it takes the body to be able to do. */
  private record Answer(LivePath path, Abilities abilities) {}

  /**
   * The way on. What is too large for one search to see all of takes a large one to tell that there
   * is no way off it unhurt, and then another to find one that hurts.
   */
  private Answer ask(SearchRequest request, Scene scene) {
    var asked = request;
    var found = charts.find(scene.blocks(), asked);
    var deep = !found.complete() && !found.effort().shutIn() && charts.large(scene.tick());
    if (deep) {
      asked = request.withBudget(DEEP * SearchRequest.ORDINARY_BUDGET);
      found = charts.find(scene.blocks(), asked);
    }
    var unhurt = answer(found, request);
    var nowhere = found.outcome() == LivePath.Outcome.NONE && bearings.lastResort();
    if (!nowhere && (found.complete() || !bearings.baffled())) return unhurt;
    if (deep && !charts.large(scene.tick())) return unhurt;
    return hurt(asked, scene).filter(way -> nowhere || way.path().complete()).orElse(unhurt);
  }

  private static Answer answer(LivePath found, SearchRequest request) {
    return new Answer(found, request.abilities());
  }

  /**
   * The way on for a body that has none that gets it any nearer unhurt: shelling leaves pillars
   * with no way down but a fall, and staying up there is worse. One that cannot afford the fall
   * stays and fights from there.
   */
  private Optional<Answer> hurt(SearchRequest request, Scene scene) {
    var spare = Math.min(MOST_INJURY, (int) scene.self().effectiveHealth() - HEALTH_KEPT);
    if (spare < 1) return Optional.empty();
    var able = request.abilities();
    var harm = new Abilities.Injury(spare, TICKS_PER_HEALTH);
    var willing = request.with(new Abilities(able.pace(), harm, able.work()));
    return Optional.of(answer(charts.find(scene.blocks(), willing), willing))
        .filter(way -> way.path().outcome() != LivePath.Outcome.NONE);
  }

  /**
   * Whether a body that can get nearer unhurt, and so was not asked to, could fall its way there.
   */
  private boolean falls(Errand errand, Scene scene) {
    if (course.filter(now -> !now.steps().isEmpty()).isEmpty()) return false;
    var goal = Aim.end(errand, scene.blocks()).goal();
    var request = SearchRequest.of(scene.self().pos(), goal).with(abilities(scene.self()));
    return hurt(request, scene).filter(way -> way.path().complete()).isPresent();
  }

  /** On foot and unhurt. */
  private static Abilities abilities(CombatantView self) {
    return new Abilities(
        self.traversal().maySprint() ? Pace.SPRINTING : Pace.WALKING,
        Abilities.Injury.NONE,
        Optional.empty());
  }
}
