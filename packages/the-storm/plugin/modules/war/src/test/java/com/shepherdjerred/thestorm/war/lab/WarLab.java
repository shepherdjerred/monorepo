package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Army;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Muster;
import com.shepherdjerred.thestorm.war.domain.Scene;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.Toll;
import com.shepherdjerred.thestorm.war.domain.War;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.nio.file.Path;
import java.time.Duration;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;

/**
 * A whole war without a server. The rules are the plugin's own ({@link War}, {@link Muster} and
 * those of {@link Headquarters}); this moves them on in the order {@code DemoWar} does, four times
 * a second.
 */
final class WarLab {

  static final double STEP_SECONDS = 0.25;

  private static final int TICKS_PER_STEP = 5;
  private static final double BODY_REST_SECONDS = 3;

  /**
   * Everything battles on one town share; none of it changes, so many may run at once.
   *
   * @param town the ground
   * @param survey the bots' map of it
   * @param brains how the bots think
   * @param config how a war is fought and won
   */
  record Ground(Town town, Surveyed survey, SimBattle.Brains brains, WarConfig config) {

    /** {@code town} under the rules and with the bots shipped in {@code directory}. */
    static Ground of(Town town, Path directory) {
      return new Ground(
          town,
          town.survey(),
          SimBattle.Brains.shipped(directory),
          ConfigFiles.load(directory.resolve("war.yml"), WarConfig.class));
    }

    WarConfig.Rules rules() {
      return config.rules();
    }

    /** How far it is to walk between two chunks. */
    double walk(Tile from, Tile to) {
      var start = new Cell(from.x(), from.z());
      var end = new Cell(to.x(), to.z());
      var posts = survey.posts();
      return posts.containsKey(start) && posts.containsKey(end)
          ? survey.walk(start, end)
          : Double.POSITIVE_INFINITY;
    }

    /** Where somebody can stand in {@code tile}. */
    List<Spot> posts(Tile tile) {
      return survey.posts().getOrDefault(new Cell(tile.x(), tile.z()), List.of());
    }
  }

  /**
   * What is fought.
   *
   * @param course the course
   * @param gear what its automatons wear
   * @param terms what is different from a war on a server
   */
  record Fight(Course course, Gear gear, Terms terms) {

    Fight(Course course, Gear gear, double seconds) {
      this(course, gear, new Terms(seconds, true, Set.of()));
    }
  }

  /**
   * What may be changed about a fight to find something out.
   *
   * @param seconds when to stop at the latest, if that is before the rules would
   * @param craters whether blasts dig holes, or only hurt
   * @param lone the sides whose automatons fight without squads, as they did before there were any
   */
  record Terms(double seconds, boolean craters, Set<Side> lone) {}

  /** A finished battle. */
  record Result(long seed, Scorecard card, long hash, Replay replay) {}

  private static final class Body {
    private final UUID id;
    private final Side side;
    private final boolean archer;
    private double rest;
    private boolean fighting;
    private boolean stuck;

    private Body(UUID id, Side side, boolean archer) {
      this.archer = archer;
      this.id = id;
      this.side = side;
    }
  }

  private final Ground ground;
  private final Fight fight;
  private final long seed;
  private final Landscape land;
  private final Groundwork works;
  private final SimBattle battle;
  private final Map<Side, List<Vec3>> goals = new EnumMap<>(Side.class);
  private final Map<Tile, List<Spot>> posts = new HashMap<>();
  private final War war;
  private final Headquarters headquarters;
  private final Map<UUID, Body> bodies = new LinkedHashMap<>();
  private final SplittableRandom random;
  private final Sappers sappers;
  private final Optional<Guest> guest;
  private final Replay replay;
  private int step;
  private int captured;
  private int rescues;
  private Side shelled = Side.ATTACKERS;
  private long alive;

  private WarLab(Ground ground, Fight fight, long seed) {
    this.ground = ground;
    this.fight = fight;
    this.seed = seed;
    random = new SplittableRandom(seed);
    sappers = new Sappers(ground.config().arms().explosives().satchel());
    land = ground.town().land().copy();
    works = new Groundwork(land, this::errand);
    battle = new SimBattle(ground.brains(), ground.survey(), works, seed);
    ground
        .survey()
        .posts()
        .forEach((cell, spots) -> posts.put(new Tile(cell.x(), cell.z()), spots));
    war = war();
    replay = new Replay(fight.course(), seed, land, war.conquest());
    headquarters = new Headquarters(ground, war, fight.terms().lone());
    for (var n = 0; n < Army.liveCap(fight.course().size()); n++) {
      enlist(Side.ATTACKERS, n);
      if (fight.course().defended()) enlist(Side.DEFENDERS, n);
    }
    guest =
        fight.course().played()
            ? Optional.of(new Guest(ground, battle, war.conquest(), random.split()))
            : Optional.empty();
    guest.ifPresent(_ -> replay.cast(Guest.ID, Guest.SIDE, false));
  }

  /** Fights {@code fight} once. The same seed always gives the same battle. */
  static Result run(Ground ground, Fight fight, long seed) {
    return new WarLab(ground, fight, seed).run();
  }

  private War war() {
    var rules = ground.rules();
    var size = fight.course().size();
    var area = ground.town().area();
    var tiles = posts.keySet().stream().filter(area::contains).toList();
    var edge = tiles.stream().filter(tile -> tile.x() == area.from().x()).toList();
    var cap = Army.liveCap(size);
    return new War(
        new Conquest(tiles, edge, rules.capture().seconds(), rules.capture().winShare()),
        new Army(size, cap),
        new Army(fight.course().defended() ? size : 0, cap),
        Math.min(rules.length().seconds(size), fight.terms().seconds()));
  }

  private void enlist(Side side, int number) {
    var archer = ground.rules().automatons().archer(number);
    var soldier =
        battle.enlist(
            new BattleBots.Recruit(side.key(), archer, ground.rules().automatons().skill()));
    bodies.put(soldier.id(), new Body(soldier.id(), side, archer));
    headquarters.enlist(soldier.id(), side, archer);
    replay.cast(soldier.id(), side, archer);
  }

  private Result run() {
    var started = System.nanoTime();
    var ending = Optional.<War.Ending>empty();
    while (ending.isEmpty()) {
      replay.frame(now(), battle.sightings());
      for (var n = 0; n < TICKS_PER_STEP; n++) {
        guest.ifPresent(Guest::tick);
        battle.tick();
      }
      watch();
      var worked = land.worked();
      if (!worked.isEmpty()) replay.changed(now(), worked);
      ending = step();
    }
    replay.frame(now(), battle.sightings());
    replay.over(now(), ending.orElseThrow());
    battle.close();
    var tally = battle.tally();
    var card =
        new Scorecard(
            new Scorecard.Outcome(
                ending.orElseThrow(),
                step * STEP_SECONDS,
                captured,
                headquarters.teamwork().with(guest, headquarters.calls())),
            new Scorecard.Losses(
                lost(Side.ATTACKERS), lost(Side.DEFENDERS), works.toil(alive * STEP_SECONDS)),
            tally,
            new Scorecard.Pace(
                Duration.ofNanos(System.nanoTime() - started),
                Duration.ofNanos(tally.thinkNanos())));
    return new Result(seed, card, battle.hash(), replay);
  }

  private long now() {
    return (long) step * TICKS_PER_STEP;
  }

  private int lost(Side side) {
    return war.army(side).size() - war.army(side).left();
  }

  /** Notes in the replay who has just got stuck, and who the server would have moved. */
  private void watch() {
    for (var seen : automatons()) {
      var body = body(seen.id());
      if (seen.alive()) alive++;
      var stuck = seen.stuck();
      if (stuck && !body.stuck) replay.event(now(), "stuck", body.id);
      body.stuck = stuck;
    }
    var rescued = battle.tally().trouble().rescued();
    for (; rescues < rescued.size(); rescues++) {
      replay.event(now(), "rescue", rescued.get(rescues));
    }
  }

  private List<Sighting> automatons() {
    return battle.sightings().stream().filter(seen -> bodies.containsKey(seen.id())).toList();
  }

  private Body body(UUID id) {
    var body = bodies.get(id);
    if (body == null) throw new IllegalArgumentException("no automaton " + id);
    return body;
  }

  /** Moves the war on by {@link #STEP_SECONDS}; says how it ended, if it has. */
  private Optional<War.Ending> step() {
    step++;
    bury();
    guest.ifPresent(player -> player.watch(headquarters.led(), STEP_SECONDS));
    var standing = standing();
    guest.ifPresent(player -> player.stand(standing));
    for (var capture : war.advance(standing, STEP_SECONDS)) {
      if (capture.by() == Side.ATTACKERS) captured++;
      replay.taken(now(), capture);
    }
    var ending = war.ending();
    if (ending.isPresent()) return ending;
    reinforce(standing);
    if (fight.course().shelling().due(step * STEP_SECONDS, STEP_SECONDS)) shell();
    sap();
    for (var side : Side.values()) {
      if (war.army(side).live() == 0) continue;
      var players =
          side == Guest.SIDE ? guest.map(Guest::tiles).orElseGet(Map::of) : Map.<UUID, Tile>of();
      var scene = new Scene(war, standing, living(side), players);
      headquarters.orders(side, scene, step).ifPresent(next -> order(side, next));
    }
    return Optional.empty();
  }

  private void bury() {
    for (var body : bodies.values()) {
      if (body.fighting && !battle.alive(body.id)) {
        body.fighting = false;
        body.rest = BODY_REST_SECONDS;
        sappers.fallen(body.id);
        war.army(body.side).lose();
        replay.event(now(), "death", body.id);
      }
      body.rest = Math.max(0, body.rest - STEP_SECONDS);
    }
  }

  private Map<Tile, Headcount> standing() {
    var standing = new HashMap<Tile, Headcount>();
    for (var seen : automatons()) {
      var body = body(seen.id());
      if (!body.fighting) continue;
      var feet = BlockPos.of(seen.stance().pos());
      standing.compute(
          Tile.at(feet.x(), feet.z()),
          (ignored, count) -> (count == null ? Headcount.NOBODY : count).plus(body.side));
    }
    return standing;
  }

  /** Where the living of {@code side} are, those who have only just joined too. */
  private Map<UUID, Tile> living(Side side) {
    var living = new LinkedHashMap<UUID, Tile>();
    for (var seen : automatons()) {
      var body = body(seen.id());
      if (!body.fighting || body.side != side) continue;
      var feet = BlockPos.of(seen.stance().pos());
      living.put(body.id, Tile.at(feet.x(), feet.z()));
    }
    return living;
  }

  private void reinforce(Map<Tile, Headcount> standing) {
    guest
        .filter(Guest::rested)
        .ifPresent(player ->
            player.spawn(
                muster(new Body(Guest.ID, Guest.SIDE, false), standing),
                Armory.arms(fight.gear())));
    for (var body : bodies.values()) {
      var army = war.army(body.side);
      if (body.fighting || body.rest > 0 || !army.canSend()) continue;
      var at = muster(body, standing);
      var number = army.send();
      battle.spawn(body.id, at);
      var gear = fight.gear().of(number);
      var sapper = ground.rules().automatons().sapper(number, body.archer);
      battle.arm(body.id, sapper ? Armory.sapper(gear) : Armory.arms(gear), Armory.ARROWS);
      if (sapper) sappers.equip(body.id);
      body.fighting = true;
      replay.event(now(), "spawn", body.id);
    }
  }

  /** Where {@code body} joins: a post behind its side's front, or its base. */
  private Spot muster(Body body, Map<Tile, Headcount> standing) {
    var side = body.side;
    var way =
        new Muster.Way(
            ground.rules().joining().depth(side), ground::walk, headquarters.rally(side, body.id));
    var tile =
        body.id.equals(Guest.ID)
            ? Muster.rejoin(war.conquest(), side, standing, way)
            : Muster.ground(war.conquest(), side, standing, way);
    var choices =
        tile.map(at -> posts(at).stream().filter(this::stands).toList())
            .filter(spots -> !spots.isEmpty())
            .orElseGet(() -> base(side));
    return choices.get(random.nextInt(choices.size()));
  }

  /** The posts in the base's own chunk, or the base itself when that has none. */
  private List<Spot> base(Side side) {
    var base = spot(side);
    var spots = posts(Tile.at((int) Math.floor(base.x()), (int) Math.floor(base.z())));
    return spots.isEmpty() ? List.of(base) : spots;
  }

  private Spot spot(Side side) {
    return Optional.ofNullable(ground.town().field().bases().get(side.key())).orElseThrow();
  }

  private List<Spot> posts(Tile tile) {
    return posts.getOrDefault(tile, List.of());
  }

  /** Whether {@code spot} still has ground under it and room to stand in. */
  private boolean stands(Spot spot) {
    var feet = BlockPos.of(new Vec3(spot.x(), spot.y() + 0.5, spot.z()));
    var blocks = land.blocks();
    return !blocks.shape(feet).blocksMovement()
        && !blocks.shape(feet.up()).blocksMovement()
        && blocks.shape(feet.down()).standable();
  }

  /** The posts in each chunk the next blast may fall in. */
  private List<List<Spot>> targets() {
    var chunks =
        switch (fight.course().shelling().aim()) {
          case FRONT -> war.conquest().front(Side.ATTACKERS);
          case BOTH -> living(shelled).values();
        };
    return chunks.stream().map(this::posts).filter(spots -> !spots.isEmpty()).toList();
  }

  /** Drops a blast on a post, unless the side whose turn it is stands near none. */
  private void shell() {
    var targets = targets();
    shelled = shelled.other();
    if (targets.isEmpty()) return;
    var spots = targets.get(random.nextInt(targets.size()));
    var spot = spots.get(random.nextInt(spots.size()));
    var middle = BlockPos.of(new Vec3(spot.x(), spot.y(), spot.z()));
    blast(middle.center(), fight.course().shelling().power(), Optional.empty());
  }

  /** Has the sappers work, and everybody else keep clear of those about to blow up. */
  private void sap() {
    for (var sapper : sappers.work(battle.sightings(), STEP_SECONDS)) {
      if (!battle.alive(sapper.id())) continue; // Another's charge caught it first.
      blast(sapper.stance().pos().plus(0, 0.5, 0), sappers.power(), Optional.of(sapper.id()));
    }
    battle.avoid(sappers.dangers(battle.sightings()));
  }

  /** Blows up: whoever is near is hurt first, and then the ground goes. */
  private void blast(Vec3 at, double power, Optional<UUID> carrier) {
    battle.blast(at, power, carrier);
    replay.blast(now(), at, Toll.reach(power));
    if (!fight.terms().craters()) return;
    replay.changed(now(), land.crater(BlockPos.of(at), power * Course.Shelling.HOLE_PER_POWER));
  }

  private void order(Side side, List<Order> orders) {
    battle.orders(side.key(), orders);
    goals.put(
        side,
        orders.stream()
            .map(order -> posts(new Tile(order.cell().x(), order.cell().z())).getFirst())
            .map(post -> new Vec3(post.x(), post.y(), post.z()))
            .distinct()
            .toList());
  }

  /** Where an automaton is, and everywhere its side is sent: nothing here tells which is its. */
  private Groundwork.Errand errand(UUID id) {
    var seen =
        battle.sightings().stream()
            .filter(sighting -> sighting.id().equals(id))
            .findFirst()
            .orElseThrow();
    return new Groundwork.Errand(seen.stance().pos(), goals.getOrDefault(body(id).side, List.of()));
  }
}
