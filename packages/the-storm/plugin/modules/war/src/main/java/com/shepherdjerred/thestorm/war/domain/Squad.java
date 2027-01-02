package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Some automatons who fight together, with one order between them. Told to take a chunk, they
 * gather beside it first and go in together; whoever comes back from the dead meanwhile waits where
 * they gathered instead of running in alone. When too many fall they stop, and then pull back.
 */
final class Squad {

  /** The share of a squad that is enough to go in without waiting for the rest. */
  private static final double READY = 0.8;

  /** How long it waits for enough of it to get to where it gathers, when enough of it lives. */
  private static final double STRANDED_SECONDS = 20;

  /** How long after the last attack on the chunk it holds it is needed no more. */
  private static final double CALM_SECONDS = 10;

  private final int id;
  private final Footing footing;
  private final WarConfig.Squads rules;
  private final Set<UUID> roster = new LinkedHashSet<>();
  private Optional<Aim> aim = Optional.empty();
  private Optional<Tile> rally = Optional.empty();
  private Optional<Push> push = Optional.empty();
  private int strength;
  private double waited;
  private double stranded;
  private double quiet;
  private boolean moved;
  private Cause why = Cause.RECOVERED;

  Squad(int id, Footing footing, WarConfig.Squads rules) {
    this.id = id;
    this.footing = footing;
    this.rules = rules;
  }

  int id() {
    return id;
  }

  Set<UUID> roster() {
    return roster;
  }

  Optional<Aim> aim() {
    return aim;
  }

  boolean does(Job job) {
    return aim.filter(order -> order.job() == job).isPresent();
  }

  /** Why it has the order it has, or has none. */
  Cause why() {
    return why;
  }

  /** Lets {@code bots} go, those in the middle of a push too. */
  void dismiss(Collection<UUID> bots) {
    roster.removeAll(bots);
    push.ifPresent(party -> party.dismiss(bots));
  }

  boolean pushing() {
    return push.isPresent();
  }

  /** Where it comes together, and its fallen find it. */
  Optional<Tile> rally() {
    return rally;
  }

  /** Whether it is still gathering to take its chunk. */
  boolean gathering() {
    return does(Job.TAKE) && push.isEmpty();
  }

  List<UUID> living(Scene scene) {
    return roster.stream().filter(scene.bots()::containsKey).toList();
  }

  /**
   * The chunk most of it is in, or the nearest of its side's own when nobody can stand there; where
   * it was to gather when none of it lives.
   */
  Optional<Tile> where(Scene scene) {
    return most(scene, roster).or(() -> rally);
  }

  private Optional<Tile> most(Scene scene, Collection<UUID> bots) {
    return scene.most(bots).flatMap(at -> footing.near(at, scene.conquest()));
  }

  /** Sets how many it is when whole. */
  void whole(int bots) {
    strength = bots;
  }

  /** Whether {@code bots} are too few for it to fight on. */
  boolean broken(int bots) {
    return bots < strength * rules.retreatBelow();
  }

  boolean ready(int bots) {
    return bots >= Math.ceil(strength * READY);
  }

  /** Whether its push is getting nowhere. */
  boolean stalled() {
    return push.filter(Push::stalled).isPresent();
  }

  /** Whether too few of it have got to where it gathers for too long. */
  boolean stranded() {
    return stranded >= STRANDED_SECONDS;
  }

  /** Whether it has already tried gathering somewhere else. */
  boolean moved() {
    return moved;
  }

  /** Gathers in {@code at} instead, where more of it can get. */
  void move(Tile at) {
    regroup(at);
    moved = true;
  }

  /** Lets {@code seconds} go by with the chunk it holds {@code attacked} or not. */
  void hold(boolean attacked, double seconds) {
    quiet = attacked ? 0 : quiet + seconds;
  }

  /** Whether nobody has attacked what it holds for a while, if anybody ever did. */
  boolean calm() {
    return quiet >= CALM_SECONDS;
  }

  /** Gives it an order, to gather in {@code at} first; the order it has already changes nothing. */
  void order(Aim next, Tile at, Cause cause) {
    if (aim.filter(next::equals).isPresent()) return;
    aim = Optional.of(next);
    why = cause;
    moved = false;
    quiet = CALM_SECONDS;
    regroup(at);
  }

  void regroup(Tile at) {
    stranded = 0;
    rally = Optional.of(at);
    push = Optional.empty();
    waited = 0;
  }

  /** Ends its order because of {@code cause}. */
  void release(Cause cause) {
    why = cause;
    aim = Optional.empty();
    push = Optional.empty();
  }

  /** Goes in at once with everybody, and some of them to take {@code other} if there is one. */
  void spread(Scene scene, Optional<Tile> other) {
    var living = living(scene);
    if (!broken(living.size())) go(living, other);
  }

  /**
   * Moves a push on by {@code seconds}.
   *
   * @param comrades whether another squad is still gathering for the same chunk
   */
  void advance(Scene scene, boolean comrades, double seconds) {
    var living = living(scene);
    var here =
        living.stream()
            .filter(bot -> rally.filter(at -> at.equals(scene.bots().get(bot))).isPresent())
            .toList();
    if (push.isPresent()) {
      push.orElseThrow().advance(scene, here, seconds);
    } else {
      if (broken(here.size()) && !broken(living.size())) stranded += seconds;
      gather(here, comrades, seconds);
    }
  }

  private void gather(List<UUID> here, boolean comrades, double seconds) {
    if (here.isEmpty() || broken(here.size())) return;
    waited += seconds;
    var late = waited >= rules.gatherSeconds();
    if (late || (ready(here.size()) && !comrades)) go(here, Optional.empty());
  }

  private void go(List<UUID> bots, Optional<Tile> aside) {
    stranded = 0;
    push = Optional.of(new Push(aim.orElseThrow(), aside, bots, rules));
  }

  /** Whether its push has lost too many to go on. */
  boolean beaten() {
    return push.filter(party -> party.beaten(strength)).isPresent();
  }

  /** What each of it does now. */
  List<Task> tasks(Scene scene) {
    if (aim.isEmpty() || roster.isEmpty()) return List.of();
    var order = aim.orElseThrow();
    var at = rally.orElseGet(order::tile);
    if (push.isEmpty()) {
      var job = order.job() == Job.TAKE ? Job.REGROUP : order.job();
      return List.of(new Task(order, job, at, List.copyOf(roster)));
    }
    var party = push.orElseThrow();
    var tasks = party.tasks(scene, most(scene, party.bots()).orElse(at));
    var rest = roster.stream().filter(bot -> !party.has(bot)).toList();
    if (!rest.isEmpty()) tasks.add(new Task(order, Job.REGROUP, at, rest));
    return tasks;
  }
}
