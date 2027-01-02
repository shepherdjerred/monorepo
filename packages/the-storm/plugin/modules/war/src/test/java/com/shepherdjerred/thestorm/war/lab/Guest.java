package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;

/**
 * A player among the attackers who keeps to a script: runs to ground that can be taken, stops,
 * turns round, runs on, and fights whoever comes close. It measures the company it has.
 */
final class Guest {

  static final UUID ID = new UUID(1, 0);
  static final Side SIDE = Side.ATTACKERS;

  /** How near an automaton is to be company. */
  private static final double NEAR = 10;

  /** How far to either side of the aim is in front of it, in degrees. */
  private static final double AIM = 30;

  private static final Set<Hop> ON_FOOT = Set.of(Hop.WALK, Hop.JUMP);
  private static final double FOE = 8;
  private static final double REACH = 2.5;
  private static final double REST_SECONDS = 5;
  private static final int TURN = 12;

  /** What the script says to do, one after the other. */
  private enum Act {
    RUN(160),
    STOP(60),
    TURN(80),
    FIGHT(0);

    private final int ticks;

    Act(int ticks) {
      this.ticks = ticks;
    }

    private Act next() {
      return switch (this) {
        case RUN -> STOP;
        case STOP -> TURN;
        case TURN, FIGHT -> RUN;
      };
    }
  }

  /** Time that was watched, in steps, and how it was spent. */
  private static final class Watched {
    private int all;
    private int escorted;
    private int led;
    private int blocked;
    private int stoodBefore;
    private int company;
    private int ahead;
  }

  /**
   * The company a player had.
   *
   * @param shares the share of the time for each thing that was watched, by what the player did
   */
  record Company(Map<String, Object> shares) {
    Map<String, Object> scores() {
      return shares;
    }
  }

  private final WarLab.Ground ground;
  private final SimBattle battle;
  private final Conquest conquest;
  private final SplittableRandom random;
  private final Deque<Waypoint> path = new ArrayDeque<>();
  private final Map<Act, Watched> watched = new EnumMap<>(Act.class);
  private Act act = Act.RUN;
  private int left = Act.RUN.ticks;
  private double rest;
  private double yaw = -90;

  Guest(WarLab.Ground ground, SimBattle battle, Conquest conquest, SplittableRandom random) {
    this.ground = ground;
    this.battle = battle;
    this.conquest = conquest;
    this.random = random;
    battle.join(ID, SIDE.key());
  }

  private Optional<Sighting> self() {
    return battle.sightings().stream()
        .filter(seen -> seen.id().equals(ID) && seen.alive())
        .findFirst();
  }

  private Optional<Tile> tile() {
    return self()
        .map(seen -> {
          var feet = BlockPos.of(seen.stance().pos());
          return Tile.at(feet.x(), feet.z());
        });
  }

  /** Counts it among those {@code standing} in each chunk, as the server counts players. */
  void stand(Map<Tile, Headcount> standing) {
    tile()
        .ifPresent(at -> standing.put(at, standing.getOrDefault(at, Headcount.NOBODY).plus(SIDE)));
  }

  /** Where it is, when that is on the battlefield. */
  Map<UUID, Tile> tiles() {
    return tile().flatMap(conquest::nearest).map(at -> Map.of(ID, at)).orElseGet(Map::of);
  }

  /** Whether it is time for it to come back, or to turn up at all. */
  boolean rested() {
    return self().isEmpty() && rest <= 0;
  }

  void spawn(Spot at, SimBattle.Arms arms) {
    battle.spawn(ID, at);
    battle.arm(ID, arms, 0);
    path.clear();
    begin(Act.RUN);
    rest = REST_SECONDS;
  }

  /** Decides what to do in the next tick. */
  void tick() {
    self().ifPresent(seen -> battle.players().tell(ID, next(seen.stance().pos())));
  }

  private List<BodyCommand> next(Vec3 at) {
    var foe =
        battle.sightings().stream()
            .filter(seen -> seen.alive() && !seen.side().equals(SIDE.key()))
            .filter(seen -> seen.stance().pos().distance(at) <= FOE)
            .min(Comparator.comparingDouble(seen -> seen.stance().pos().distance(at)));
    if (foe.isPresent()) return fight(at, foe.orElseThrow());
    if (act == Act.FIGHT) begin(Act.STOP);
    if (left-- <= 0) begin(act.next());
    return switch (act) {
      case RUN -> run(at);
      case TURN -> {
        if (left >= Act.TURN.ticks - TURN) yaw += 180.0 / TURN;
        yield List.of(look(), new BodyCommand.Stop());
      }
      case STOP, FIGHT -> List.of(look(), new BodyCommand.Stop());
    };
  }

  private void begin(Act next) {
    act = next;
    left = next.ticks;
  }

  private BodyCommand look() {
    return new BodyCommand.Look(yaw, 0);
  }

  private List<BodyCommand> fight(Vec3 at, Sighting foe) {
    act = Act.FIGHT;
    path.clear();
    var there = foe.stance().pos();
    var facing = Facing.looking(at, there.equals(at) ? there.plus(1, 0, 0) : there);
    yaw = facing.yaw();
    var commands = new ArrayList<BodyCommand>();
    commands.add(new BodyCommand.Look(facing.yaw(), facing.pitch()));
    commands.add(
        there.distance(at) > REACH
            ? new BodyCommand.MoveToward(there, false)
            : new BodyCommand.Stop());
    commands.add(battle.players().strike(foe.id()));
    return commands;
  }

  private List<BodyCommand> run(Vec3 at) {
    while (!path.isEmpty() && path.getFirst().pos().horizontalDistance(at) < 0.4) {
      path.removeFirst();
    }
    if (path.isEmpty()) plot(at);
    var next = path.peekFirst();
    if (next == null) return List.of(look(), new BodyCommand.Stop());
    if (next.pos().horizontalDistance(at) > 0.1) {
      yaw = Facing.of(next.pos().minus(at).horizontal()).yaw();
    }
    var commands = new ArrayList<BodyCommand>();
    commands.add(look());
    commands.add(new BodyCommand.MoveToward(next.pos(), true, next.hop()));
    if (next.hop() == Hop.JUMP) commands.add(new BodyCommand.Jump());
    return commands;
  }

  /** Picks somewhere in a chunk that can be taken, and the way there on foot. */
  private void plot(Vec3 at) {
    var front = conquest.front(SIDE);
    if (front.isEmpty()) return;
    var spots = ground.posts(front.get(random.nextInt(front.size())));
    var spot = spots.get(random.nextInt(spots.size()));
    var graph = ground.survey().nav().graph();
    var from = graph.nearestNodeWithin(at, 3);
    var to = graph.nearestNodeWithin(new Vec3(spot.x(), spot.y(), spot.z()), 2);
    if (from.isEmpty() || to.isEmpty()) return;
    var onFoot =
        new NavGraph.PathWeights(
            node -> 0,
            edge -> 0,
            new NavGraph.EdgeMotion(
                graph::edgeCost, edge -> ON_FOOT.contains(graph.edgeHop(edge)), 1));
    graph
        .path(from.getAsInt(), to.getAsInt(), onFoot, graph.workspace())
        .ifPresent(way -> path.addAll(way.toFollow()));
  }

  /** Notes who is near it, its {@code squad} or not, {@code seconds} after the last time. */
  void watch(Set<UUID> squad, double seconds) {
    var seen = self();
    if (seen.isEmpty()) {
      rest = Math.max(0, rest - seconds);
      return;
    }
    var at = seen.orElseThrow().stance().pos();
    var near =
        battle.sightings().stream()
            .filter(other -> other.alive() && !other.id().equals(ID))
            .filter(other -> other.side().equals(SIDE.key()))
            .filter(other -> other.stance().pos().distance(at) <= NEAR)
            .toList();
    var own = near.stream().filter(other -> squad.contains(other.id())).toList();
    var notes = watched.computeIfAbsent(act, _ -> new Watched());
    notes.all++;
    notes.company += own.size();
    notes.ahead += ahead(at, own);
    if (near.size() >= 3) notes.escorted++;
    if (own.size() >= 3) notes.led++;
    if (ahead(at, near) > 0) notes.blocked++;
    if (ahead(at, own) > 0) notes.stoodBefore++;
  }

  /** How many of {@code near} are in front of its aim. */
  private int ahead(Vec3 at, List<Sighting> near) {
    return (int)
        near.stream()
            .map(other -> other.stance().pos().minus(at).horizontal())
            .filter(away -> !away.isZero())
            .filter(away -> Math.abs(new Facing(yaw, 0).yawDelta(Facing.of(away))) <= AIM)
            .count();
  }

  /** The company it had, and how many of the {@code calls} it heard came in a minute. */
  Company company(int calls) {
    var shares = new LinkedHashMap<String, Object>();
    var all = new Watched();
    watched.forEach((_, notes) -> {
      all.all += notes.all;
      all.escorted += notes.escorted;
      all.led += notes.led;
      all.blocked += notes.blocked;
      all.stoodBefore += notes.stoodBefore;
      all.company += notes.company;
      all.ahead += notes.ahead;
    });
    score(shares, "", all);
    shares.put(
        "calls a minute",
        all.all == 0 ? 0 : Scorecard.round(calls * 60 / (all.all * WarLab.STEP_SECONDS)));
    // Every act has its columns, even one the player never got to.
    for (var doing : Act.values()) {
      score(shares, doing.name() + " ", watched.getOrDefault(doing, new Watched()));
    }
    return new Company(shares);
  }

  private static void score(Map<String, Object> shares, String when, Watched notes) {
    shares.put(when + "s", Scorecard.round(notes.all * WarLab.STEP_SECONDS));
    shares.put(when + "3 near %", percent(notes.escorted, notes.all));
    shares.put(when + "3 own %", percent(notes.led, notes.all));
    shares.put(when + "own ahead %", percent(notes.ahead, notes.company));
    shares.put(when + "any own ahead %", percent(notes.stoodBefore, notes.all));
    shares.put(when + "any ahead %", percent(notes.blocked, notes.all));
  }

  private static double percent(int some, int all) {
    return all == 0 ? 0 : Scorecard.round(100.0 * some / all);
  }
}
