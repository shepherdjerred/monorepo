package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;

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

  /** How many times longer than it should digging may take. */
  private static final int SLOWLY = 2;

  /** An errand that has moved further than this is worth digging another way for. */
  private static final double ELSEWHERE = 24;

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

    /**
     * Everywhere that can be walked to, or up to the goal. Empty if there is no time for all of it
     * now: whoever asks again soon is told in the end.
     */
    default Optional<Reach> reach(Scene scene, SearchRequest request) {
      return Optional.of(new Flood(scene.blocks()).from(scene.blocks(), request));
    }

    /**
     * Everywhere that can be walked to, if that is known already and is not the goal. It may hold
     * some that no longer can be, but leaves out none that can.
     */
    default Optional<Reach> cutOff(Scene scene, SearchRequest request) {
      return Optional.empty();
    }

    /** Whether a friend is making a way that would serve {@code claim}. */
    default boolean taken(Claim claim, long tick) {
      return false;
    }

    /** Takes {@code claim} until {@code until}; false if a friend has been before it. */
    default boolean claim(Claim claim, long tick, long until) {
      return true;
    }

    Recheck recheck(BlockView blocks, ShortRange.Ahead ahead);

    /**
     * How far it is to {@code end} by a map of the whole field, if there is one that has a way
     * there from {@code from} and time to look. It may be out of date, so it says where to look
     * first and no more.
     */
    default Optional<Goal.Guide> guide(Vec3 from, Vec3 end, long tick) {
      return Optional.empty();
    }
  }

  /**
   * An automaton's situation.
   *
   * @param self its body
   * @param tick now
   * @param blocks the ground now
   * @param hands what it may be doing there
   */
  public record Scene(CombatantView self, long tick, BlockView blocks, Hands hands) {

    /** The same for one that can neither dig nor build. */
    public Scene(CombatantView self, long tick, BlockView blocks, boolean fighting) {
      this(self, tick, blocks, new Hands(fighting, Optional::empty));
    }
  }

  /**
   * What an automaton does with its hands.
   *
   * @param fighting whether it may be standing where it is to fight
   * @param work what it can dig and build
   */
  public record Hands(boolean fighting, Supplier<Optional<BlockWork>> work) {}

  private final long id;
  private final Chartroom charts;
  private final Mires mires = new Mires();
  private final Bearings bearings;
  private final Breakout breakout;
  private Optional<Course> course = Optional.empty();
  private Vec3 anchor = Vec3.ZERO;
  private long anchored = -1;
  private long tried = Long.MIN_VALUE / 2;
  private boolean bogged;
  private boolean hopeless;
  private boolean opened;
  private Optional<Labour> cleared = Optional.empty();

  public Pilot(long id, Chartroom charts) {
    this.id = id;
    this.charts = charts;
    bearings = new Bearings(charts);
    breakout = new Breakout(charts);
  }

  /** Forgets the path: the automaton is not being sent anywhere. */
  public void rest() {
    hopeless = false;
    course = Optional.empty();
    bearings.rest();
    breakout.rest();
    anchored = -1;
  }

  /**
   * The way on for {@code errand}, nearest first: nothing in it once the automaton is there, and
   * empty when no way was found. One that can get no nearer is there already.
   */
  public Optional<List<Waypoint>> lead(Errand errand, Scene scene) {
    var digging = digging();
    course = course.map(now -> now.behind(scene.self(), scene.blocks()));
    opened |= digging && !digging();
    watch(scene);
    if (due(errand, scene)) plan(errand, scene);
    else if (breakout.pending(scene.tick()) && !flying(scene)) dig(errand, scene);
    return course.map(Course::waypoints);
  }

  /**
   * Whether it is known that {@code errand} cannot be walked to: everywhere the body can get to has
   * been looked at, and it is not there. A search that stopped short is not enough.
   */
  public boolean atALoss(Errand errand, Scene scene) {
    return breakout.atALoss(toTheEnd(errand, scene), scene);
  }

  /** Whether that is known, and there are no more than {@code cells} that it can walk to. */
  public boolean shutIn(Errand errand, Scene scene, int cells) {
    return around(errand, scene).filter(around -> around.count() <= cells).isPresent();
  }

  /** If it is known that {@code errand} cannot be walked to, everywhere that can be. */
  public Optional<Reach> around(Errand errand, Scene scene) {
    return charts.cutOff(scene, toTheEnd(errand, scene));
  }

  /**
   * Everywhere that can be walked to, if it turns out that {@code errand} cannot be. It takes more
   * than one thought to find out, which ends sooner if {@code errand} can.
   */
  public Optional<Reach> lacks(Errand errand, Scene scene) {
    return charts.reach(scene, toTheEnd(errand, scene)).filter(reach -> !reach.met());
  }

  private boolean digging() {
    return course.filter(Course::labours).isPresent();
  }

  /** The way it is on, if it has to dig or build for it, in its life number {@code life}. */
  public Optional<Toil> toil(int life) {
    return course
        .filter(Course::labours)
        .map(now -> new Toil(life, now.from().cell(), now.steps(), cleared));
  }

  /** The steps it is about to make. */
  public List<Step> ahead() {
    return course.map(Course::steps).orElseGet(List::of).stream().limit(STEPS_CHECKED).toList();
  }

  /** Notices a body getting nowhere, and holds it against the step it is at. */
  private void watch(Scene scene) {
    var at = scene.self().pos();
    bogged = false;
    var still = anchored >= 0 && at.distance(anchor) <= PROGRESS;
    if (!still
        || scene.hands().fighting()
        || course.filter(now -> !now.steps().isEmpty()).isEmpty()) {
      anchor = at;
      anchored = scene.tick();
      return;
    }
    var next = course.orElseThrow().steps().getFirst();
    if (scene.tick() - anchored < BOGGED_TICKS + (long) SLOWLY * next.labourTicks()) return;
    bogged = true;
    anchored = scene.tick();
    mires.add(next.cell(), scene.tick());
  }

  private boolean due(Errand errand, Scene scene) {
    var since = scene.tick() - tried;
    if (course.isEmpty()) return !hopeless || since >= PATIENCE_TICKS;
    var now = course.orElseThrow();
    if (since < HASTE_TICKS) return false;
    if (bogged) return true;
    if (flying(scene)) return false;
    // Each block broken or put down may have been the last it needed.
    if (opened || now.labours() || bearings.due(scene)) return true;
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

  /** Whether the next steps can no longer be made. */
  private boolean broken(Course now, Scene scene) {
    if (now.labours()) return blocked(now, scene, now.log().abilities().with(scene.hands().work()));
    var next = now.steps().subList(0, Math.min(STEPS_CHECKED, now.steps().size()));
    if (next.isEmpty()) return false;
    var box = Stretch.around(now.from().cell(), next);
    if (!scene.blocks().changedSince(now.log().revision(), box.low(), box.high())) return false;
    return blocked(now, scene, now.log().abilities());
  }

  private boolean blocked(Course now, Scene scene, Abilities abilities) {
    var ahead = new ShortRange.Ahead(now.from().cell(), now.steps(), STEPS_CHECKED, abilities);
    return charts.recheck(scene.blocks(), ahead).verdict() == Recheck.Verdict.BLOCKED;
  }

  private void plan(Errand errand, Scene scene) {
    tried = scene.tick();
    if (digsOn(errand, scene)) return;
    opened = false;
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
    if (before.isPresent() && course.isPresent() && !bogged) {
      var old = before.orElseThrow();
      var keep = old.outweighs(course.orElseThrow());
      if (keep && !old.astray(scene.self()) && !broken(old, scene)) course = before;
    }
    if (bearings.atALoss()) dig(errand, scene);
  }

  /**
   * Whether to go on digging: that is still the way, and nothing has opened one on foot. Each block
   * broken or put down may have.
   */
  private boolean digsOn(Errand errand, Scene scene) {
    if (bogged || !digging()) return false;
    var now = course.orElseThrow();
    if (now.errand().distance(errand.end()) > ELSEWHERE) return false;
    if (now.astray(scene.self()) || broken(now, scene)) return false;
    var onFoot = breakout.onFoot(toTheEnd(errand, scene), scene);
    if (onFoot == Breakout.OnFoot.YES || !breakout.keepsTurn(scene.tick())) return false;
    if (onFoot == Breakout.OnFoot.NO) clear(scene);
    return true;
  }

  /** Lets the body work on the next block, as it cannot do without. */
  private void clear(Scene scene) {
    cleared = toil(0).flatMap(toil -> toil.next(scene.blocks()).labour());
  }

  /**
   * What to ask to find out whether the end can be walked to, by falls it can afford if need be.
   */
  private SearchRequest toTheEnd(Errand errand, Scene scene) {
    var able = abilities(scene.self());
    var harm = new Abilities.Injury(spare(scene.self()), TICKS_PER_HEALTH);
    var goal = Aim.end(errand, scene.blocks()).goal();
    return SearchRequest.of(scene.self().pos(), goal)
        .with(new Abilities(able.pace(), harm, able.work()))
        .with(new Tolls(mires.tolls(goal, scene.tick()), Tolls.NONE.whim(), Tolls.NONE.trail()));
  }

  /** Takes up a way that has to be dug or built, if that is the only kind there is. */
  private void dig(Errand errand, Scene scene) {
    var aim = Aim.end(errand, scene.blocks());
    breakout
        .way(aim, toTheEnd(errand, scene), scene)
        .ifPresent(way -> {
          course = Optional.of(course(way, false, errand, scene));
          clear(scene);
        });
    if (!breakout.opens()) return;
    // It was waiting for this, perhaps far from where a friend has come through.
    bearings.rest();
    opened = true;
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
    var asked = bearings.request(errand, abilities(scene.self()), scene);
    return asked.with(
        new Tolls(
            mires.tolls(asked.journey().goal(), scene.tick()),
            new Tolls.Whim(id, WHIM),
            Tolls.Trail.of(trail, TRAIL)));
  }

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
    var spare = spare(scene.self());
    if (spare < 1) return Optional.empty();
    var able = request.abilities();
    var harm = new Abilities.Injury(spare, TICKS_PER_HEALTH);
    var willing = request.with(new Abilities(able.pace(), harm, able.work()));
    return Optional.of(answer(charts.find(scene.blocks(), willing), willing))
        .filter(way -> way.path().outcome() != LivePath.Outcome.NONE);
  }

  /** How much health a fall may cost it. */
  private static int spare(CombatantView self) {
    return Math.clamp((int) self.effectiveHealth() - HEALTH_KEPT, 0, MOST_INJURY);
  }

  /** On foot and unhurt. */
  private static Abilities abilities(CombatantView self) {
    return new Abilities(
        self.traversal().maySprint() ? Pace.SPRINTING : Pace.WALKING,
        Abilities.Injury.NONE,
        Optional.empty());
  }
}
