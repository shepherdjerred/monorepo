package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footways;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Runs a {@link Trial} once: the plugin's own bots, sent by an order, with no war around them. They
 * plan on the town as it was built, as they do once a battle has changed it.
 */
final class TrialRun {

  private static final double TICKS_PER_SECOND = 20;

  private static final int WALL = 2;

  /**
   * How one automaton got on.
   *
   * @param blocks how far it walked
   * @param seconds how long it took
   * @param best what anybody could do between the same two places; empty with no way on foot
   */
  record Trip(double blocks, double seconds, Optional<Footways.Best> best) {}

  /**
   * How it went.
   *
   * @param trips those who got through
   * @param trouble how the squad failed to get anywhere
   * @param quarrying how long digging through the nearest wall takes, in seconds
   */
  record Result(long seed, List<Trip> trips, Trouble trouble, double quarrying) {}

  /**
   * What held them up.
   *
   * @param stuck automaton-seconds stuck
   * @param rescues how many would have been teleported, which ends a trial
   */
  record Trouble(double stuck, int rescues, Toil toil) {}

  private static final class Walker {
    private final Vec3 start;
    private Vec3 at;
    private double walked;
    private Optional<Trip> trip = Optional.empty();

    private Walker(Vec3 start) {
      this.start = start;
      this.at = start;
    }
  }

  private final Trial trial;
  private final long seed;
  private final Trial.Mission mission;
  private final Landscape land;
  private final Groundwork works;
  private final Footways ways;
  private final SimBattle battle;
  private final Map<UUID, Walker> walkers = new LinkedHashMap<>();
  private final Replay replay;
  private double quarrying;
  private long tick;
  private long alive;

  TrialRun(WarLab.Ground ground, Trial trial, long seed) {
    this.trial = trial;
    this.seed = seed;
    var town = ground.town();
    land = town.land().copy();
    mission = new Site(town, ground.survey().posts(), land, seed).lay(trial);
    works = new Groundwork(land, this::errand);
    ways = works.ways();
    battle = new SimBattle(ground.brains(), ground.survey(), works, seed);
    var course = new Course(trial.key(), trial.squad(), false, Course.Shelling.NONE);
    var goal = new Tile(mission.goal().x(), mission.goal().z());
    replay = new Replay(course, seed, land, new Conquest(List.of(goal), List.of(goal), 1, 0.5));
    enlist(ground);
  }

  private void enlist(WarLab.Ground ground) {
    var side = Side.ATTACKERS;
    for (var start : mission.starts()) {
      var skill = ground.rules().automatons().skill();
      var id = battle.enlist(new BattleBots.Recruit(side.key(), false, skill)).id();
      battle.spawn(id, start);
      battle.arm(id, Armory.arms(Gear.IRON), 0);
      walkers.put(id, new Walker(Site.at(start)));
      replay.cast(id, side, false);
    }
    quarrying = quarrying() / TICKS_PER_SECOND;
    var watch =
        Optional.ofNullable(ground.town().field().bases().get(Side.DEFENDERS.key())).orElseThrow();
    battle.orders(
        side.key(),
        List.of(
            new Order(
                new Order.Ground(mission.goal(), watch),
                trial.squad(),
                false,
                Optional.of(mission.post()))));
  }

  private Groundwork.Errand errand(UUID id) {
    var at =
        battle.sightings().stream()
            .filter(seen -> seen.id().equals(id))
            .map(seen -> seen.stance().pos())
            .findFirst()
            .orElseThrow();
    return new Groundwork.Errand(at, List.of(Site.at(mission.post())));
  }

  /** Ticks to dig a way out through the wall to the east of the first, if there is one. */
  private double quarrying() {
    var work = battle.work(new CombatantId(0)).orElseThrow();
    var feet = mission.starts().getFirst();
    var ticks = 0;
    for (var y = 0; y < WALL; y++) {
      var took =
          work.breakTicks(
              (int) Math.floor(feet.x()) + WALL, (int) feet.y() + y, (int) Math.floor(feet.z()));
      if (took != BlockWork.UNBREAKABLE) ticks += took;
    }
    return ticks;
  }

  Result run() {
    while (tick < trial.limit() * TICKS_PER_SECOND && !over()) {
      if (tick % Replay.FRAME_TICKS == 0) replay.frame(tick, battle.sightings());
      battle.tick();
      tick++;
      battle.sightings().forEach(this::watch);
      var worked = land.worked();
      if (!worked.isEmpty()) replay.changed(tick, worked);
    }
    replay.frame(tick, battle.sightings());
    battle.close();
    var trouble = battle.tally().trouble();
    return new Result(
        seed,
        walkers.values().stream().flatMap(walker -> walker.trip.stream()).toList(),
        new Trouble(
            trouble.stuckTicks() / TICKS_PER_SECOND,
            trouble.rescued().size(),
            works.toil(alive / TICKS_PER_SECOND)),
        quarrying);
  }

  /** A teleport would be counted as getting through, so there is nothing to see after one. */
  private boolean over() {
    return !battle.tally().trouble().rescued().isEmpty()
        || walkers.values().stream().allMatch(walker -> walker.trip.isPresent());
  }

  private void watch(Sighting seen) {
    var walker = walkers.get(seen.id());
    if (walker == null || !seen.alive()) return;
    alive++;
    if (walker.trip.isPresent() || !battle.tally().trouble().rescued().isEmpty()) return;
    var at = seen.stance().pos();
    walker.walked += walker.at.horizontalDistance(at);
    walker.at = at;
    if (!mission.through().test(seen)) return;
    walker.trip =
        Optional.of(new Trip(walker.walked, tick / TICKS_PER_SECOND, ways.best(walker.start, at)));
  }

  Trial.Mission mission() {
    return mission;
  }

  /** The best way on foot from where the first begins to where it is sent. */
  Optional<Footways.Best> best() {
    return ways.best(Site.at(mission.starts().getFirst()), Site.at(mission.post()));
  }

  Replay replay() {
    return replay;
  }
}
