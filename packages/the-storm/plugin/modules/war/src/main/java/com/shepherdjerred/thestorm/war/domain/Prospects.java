package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.ToDoubleFunction;
import java.util.stream.Stream;

/** What one side's squads could do now, and how good an idea each of those is, in points. */
final class Prospects {

  /** Taking ground wins the war for one side only; the other takes it to have it back. */
  private static final double ATTACK = 8;

  private static final double COUNTER = 5;
  private static final double DEFEND = 9;
  private static final double PROGRESS = 6;
  private static final double PER_ENEMY = 0.7;
  private static final double PER_DEATH = 0.5;
  private static final double PER_CHUNK_ASIDE = 0.3;
  private static final double JUST_LOST = 3;
  private static final double RESERVE = 4;
  private static final int MANY = 5;
  private static final double COUNTER_SHARE = 0.3;
  private static final int SQUADS_WITH_RESERVE = 3;

  /** Walking this many blocks further makes a chunk one point less worth going to. */
  static final double BLOCKS_PER_POINT = 20;

  /** What gathering where the enemy is, or where another squad gathers, is like, in blocks. */
  private static final double BLOCKS_PER_ENEMY = 12;

  private static final double BLOCKS_PER_DEATH = 8;
  private static final double SAME_SIDE = 40;

  private final Side side;
  private final Roads roads;
  private final Danger danger;
  private final Scene scene;
  private final Set<Tile> lost;
  private final double middle;

  /**
   * @param ways what the side knows of the ground
   * @param lost the chunks the side has just lost
   */
  Prospects(Side side, Ways ways, Scene scene, Set<Tile> lost) {
    this.side = side;
    roads = ways.roads();
    danger = ways.danger();
    this.scene = scene;
    this.lost = lost;
    middle = scene.conquest().tiles().stream().mapToInt(Tile::z).average().orElse(0);
  }

  /** How far chunks are from each other, and how it has gone in each. */
  record Ways(Roads roads, Danger danger) {}

  /**
   * Something a squad could do.
   *
   * @param job what
   * @param tile where
   * @param worth how good an idea it is before anybody walks there
   * @param room how many squads it can use
   */
  record Prospect(Job job, Tile tile, double worth, int room) {}

  /** Everything worth doing for a side of {@code squads} squads. */
  List<Prospect> all(int squads) {
    var all = new ArrayList<Prospect>();
    for (var tile : scene.conquest().front(side)) {
      var worth = take(tile) + (lost.contains(tile) ? JUST_LOST : 0);
      all.add(new Prospect(Job.TAKE, tile, worth, enemies(tile) == 0 ? 1 : 2));
    }
    for (var tile : line()) all.add(hold(tile));
    if (squads >= SQUADS_WITH_RESERVE) reserve().ifPresent(all::add);
    return all;
  }

  /** How many of {@code squads} may be taking ground at once; the reserve only what was lost. */
  int takes(int squads) {
    var reserve = squads >= SQUADS_WITH_RESERVE && lost.isEmpty() ? 1 : 0;
    return side == Side.ATTACKERS
        ? squads - reserve
        : Math.max(1, (int) Math.round(squads * COUNTER_SHARE));
  }

  /** Whether {@code tile} is really being taken from its holder, not just walked past. */
  boolean attacked(Tile tile) {
    return scene.conquest().progress(tile) > 0 || scene.in(tile, side.other()) > 1;
  }

  /** Whether holding {@code tile} is still any use to a side of {@code squads} squads. */
  boolean matters(Tile tile, int squads) {
    var line = Set.copyOf(line());
    return line.contains(tile)
        || (squads >= SQUADS_WITH_RESERVE && tile.neighbours().stream().anyMatch(line::contains));
  }

  /** Held chunks the enemy could take next. */
  private List<Tile> line() {
    return scene.conquest().front(side.other());
  }

  private double take(Tile tile) {
    var conquest = scene.conquest();
    var friends = tile.neighbours().stream().filter(next -> conquest.holds(side, next)).count();
    var inside = danger.crowd(tile);
    return (side == Side.ATTACKERS ? ATTACK : COUNTER)
        + PROGRESS * conquest.progress(tile)
        + friends
        - PER_ENEMY * (inside + beside(tile) / 2)
        - PER_DEATH * danger.of(tile)
        - aside(tile);
  }

  private Prospect hold(Tile tile) {
    var inside = scene.in(tile, side.other());
    var progress = scene.conquest().progress(tile);
    var worth =
        attacked(tile)
            ? DEFEND + PROGRESS * progress
            : PER_ENEMY * Math.min(MANY, danger.crowd(tile) + beside(tile)) - aside(tile);
    return new Prospect(Job.HOLD, tile, worth, inside > MANY ? 2 : 1);
  }

  /** How many of the enemy have lately been in the chunks beside {@code tile}. */
  private double beside(Tile tile) {
    return tile.neighbours().stream().mapToDouble(danger::crowd).sum();
  }

  /** The enemies in {@code tile} or beside it. */
  int enemies(Tile tile) {
    return scene.near(tile, side.other());
  }

  /** What being far from the middle of the battlefield's width costs {@code tile}. */
  private double aside(Tile tile) {
    return PER_CHUNK_ASIDE * Math.abs(tile.z() - middle);
  }

  /** What walking from {@code from} to {@code to} costs; ground with no way to it costs most. */
  double walk(Optional<Tile> from, Tile to) {
    return from.map(start -> roads.walk(start, to)).orElse(0.0) / BLOCKS_PER_POINT;
  }

  /**
   * Where to gather before taking {@code target}: beside it, not on the enemy's ground, a short and
   * safe walk, and another side of it than those {@code taken} if there is one.
   */
  Optional<Tile> beside(Tile target, Optional<Tile> from, Set<Tile> taken) {
    return best(
        target.neighbours().stream()
            .filter(tile -> !scene.conquest().holds(side.other(), tile))
            .filter(tile -> Double.isFinite(roads.walk(tile, target))),
        tile -> cost(from, tile) + (taken.contains(tile) ? SAME_SIDE : 0));
  }

  /** The nearest held chunk with no enemy in it or beside it. */
  Optional<Tile> refuge(Optional<Tile> from) {
    return best(
        scene.conquest().tiles().stream()
            .filter(tile -> scene.conquest().holds(side, tile) && enemies(tile) == 0),
        tile -> cost(from, tile));
  }

  /** Waiting to be needed in the most central chunk just behind the front. */
  private Optional<Prospect> reserve() {
    var conquest = scene.conquest();
    var line = Set.copyOf(line());
    return best(
            conquest.tiles().stream()
                .filter(tile -> conquest.holds(side, tile) && !line.contains(tile))
                .filter(tile -> tile.neighbours().stream().anyMatch(line::contains)),
            this::aside)
        .map(tile -> new Prospect(Job.HOLD, tile, RESERVE, 1));
  }

  private double cost(Optional<Tile> from, Tile tile) {
    return walk(from, tile) * BLOCKS_PER_POINT
        + BLOCKS_PER_ENEMY * scene.in(tile, side.other())
        + BLOCKS_PER_DEATH * danger.of(tile);
  }

  private static Optional<Tile> best(Stream<Tile> tiles, ToDoubleFunction<Tile> cost) {
    return tiles
        .filter(tile -> Double.isFinite(cost.applyAsDouble(tile)))
        .min(Comparator.comparingDouble(cost));
  }
}
