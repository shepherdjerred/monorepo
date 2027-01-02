package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Where a side's automatons go. They work in squads: first to ground that is being lost, then to
 * take more, and the rest to hold the front. A side sticks with the chunks it was already taking
 * unless another is clearly better, so squads do not turn round halfway.
 */
public final class Deployment {

  /** A squad sent to hold ground that is being lost. */
  static final int SQUAD = 4;

  /** How many more than the enemies in a chunk go to take it, so one loss does not stall it. */
  private static final int LEAD = 2;

  private static final int MAX_SQUAD = 6;
  private static final double ATTACK_SHARE = 0.75;
  private static final double COUNTER_SHARE = 0.3;

  /** How much of a side goes along with its players. */
  private static final double FOLLOW_SHARE = 0.4;

  private static final double STICKY = 3;
  private static final double PROGRESS = 6;

  /** Walking this many blocks further makes a chunk one point less worth going to. */
  private static final double BLOCKS_PER_POINT = 20;

  /** What a chunk none of the side can walk to costs: more than anything speaks for going. */
  private static final double NO_WAY = 1_000;

  private final Side side;
  private final Roads roads;
  private Set<Tile> assaulting = Set.of();

  public Deployment(Side side, Roads roads) {
    this.side = side;
    this.roads = roads;
  }

  /** {@code bots} automatons sent to {@code tile}, to take it or to hold it. */
  public record Post(Tile tile, int bots, boolean assault) {}

  /**
   * Posts for {@code bots} automatons of which a share goes along with the side's players, wherever
   * those are; the rest carry on with the war.
   */
  public List<Post> plan(
      Conquest conquest, Map<Tile, Headcount> standing, int bots, List<Tile> players) {
    var posts = new ArrayList<Post>();
    var spare = players.isEmpty() ? 0 : (int) Math.ceil(bots * FOLLOW_SHARE);
    var left = bots - spare;
    for (var n = 0; n < players.size() && spare > 0; n++) {
      var sent = Math.ceilDiv(spare, players.size() - n);
      var tile = players.get(n);
      posts.add(new Post(tile, sent, !conquest.holds(side, tile)));
      spare -= sent;
    }
    posts.addAll(plan(conquest, standing, left));
    return posts;
  }

  private record Scored(Tile tile, double score) {}

  /** Posts for {@code bots} automatons, most important first. */
  public List<Post> plan(Conquest conquest, Map<Tile, Headcount> standing, int bots) {
    if (bots <= 0) return List.of();
    var posts = new ArrayList<Post>();
    var spare = bots;
    var share = side == Side.ATTACKERS ? ATTACK_SHARE : COUNTER_SHARE;
    var targets = ranked(conquest.front(side), tile -> assaultScore(conquest, standing, tile));
    var assaulters = targets.isEmpty() ? 0 : (int) Math.ceil(bots * share);
    for (var tile : threatened(conquest, standing)) {
      if (spare <= assaulters) break;
      var wanted = Math.max(SQUAD, standing.getOrDefault(tile, Headcount.NOBODY).of(side.other()));
      var sent = Math.min(wanted, spare - assaulters);
      posts.add(new Post(tile, sent, false));
      spare -= sent;
    }
    var assaults = assaults(targets, standing, Math.min(assaulters, spare));
    assaulting = new HashSet<>(assaults.stream().map(Post::tile).toList());
    posts.addAll(assaults);
    spare -= assaults.stream().mapToInt(Post::bots).sum();
    posts.addAll(holds(conquest, posts, spare));
    if (posts.isEmpty()) throw new IllegalStateException("no ground to send automatons to");
    return posts;
  }

  /**
   * Splits {@code bots} into squads over the best of {@code targets}, each big enough for who is
   * there: pairs walk into empty chunks, which keeps an unopposed advance moving.
   */
  private List<Post> assaults(List<Tile> targets, Map<Tile, Headcount> standing, int bots) {
    if (bots == 0 || targets.isEmpty()) return List.of();
    var squads = new ArrayList<Integer>();
    var spare = bots;
    for (var tile : targets) {
      if (spare == 0) break;
      var enemies = opposition(standing, tile);
      var wanted = Math.min(MAX_SQUAD, enemies + LEAD);
      // Too few to win there would only be lost; they join the squads that can win instead.
      if (spare < wanted && !squads.isEmpty()) break;
      var sent = Math.min(spare, wanted);
      squads.add(sent);
      spare -= sent;
    }
    var posts = new ArrayList<Post>();
    for (var n = 0; n < squads.size(); n++) {
      var extra = spare / squads.size() + (n < spare % squads.size() ? 1 : 0);
      posts.add(new Post(targets.get(n), squads.get(n) + extra, true));
    }
    return posts;
  }

  /** The enemies to expect in {@code tile}: those there, and half of those a chunk away. */
  private int opposition(Map<Tile, Headcount> standing, Tile tile) {
    var near =
        tile.neighbours().stream()
            .mapToInt(next -> standing.getOrDefault(next, Headcount.NOBODY).of(side.other()))
            .sum();
    return standing.getOrDefault(tile, Headcount.NOBODY).of(side.other()) + near / 2;
  }

  /** Spreads {@code bots} over the held chunks the enemy could take next. */
  private List<Post> holds(Conquest conquest, List<Post> already, int bots) {
    if (bots <= 0) return List.of();
    var taken = new HashSet<>(already.stream().map(Post::tile).toList());
    var line =
        ranked(
            conquest.front(side.other()).stream().filter(tile -> !taken.contains(tile)).toList(),
            tile -> -centrality(conquest, tile));
    if (line.isEmpty()) return List.of();
    var counts = new TreeMap<Integer, Integer>();
    var width = Math.min(line.size(), Math.max(1, bots / 2));
    // Spread along the whole line rather than bunched at its best-ranked end.
    for (var n = 0; n < bots; n++) counts.merge(n % width * line.size() / width, 1, Integer::sum);
    var posts = new ArrayList<Post>();
    counts.forEach((index, count) -> posts.add(new Post(line.get(index), count, false)));
    return posts;
  }

  /** Held chunks with enemies in them or partly taken, first those most lost and nearest. */
  private List<Tile> threatened(Conquest conquest, Map<Tile, Headcount> standing) {
    return ranked(
        conquest.front(side.other()).stream()
            .filter(tile ->
                conquest.progress(tile) > 0
                    || standing.getOrDefault(tile, Headcount.NOBODY).of(side.other()) > 0)
            .toList(),
        tile -> PROGRESS * conquest.progress(tile) - walk(standing, tile));
  }

  /** What getting to {@code tile} costs the side's nearest fighter, in points. */
  private double walk(Map<Tile, Headcount> standing, Tile tile) {
    return standing.entrySet().stream()
        .filter(entry -> entry.getValue().of(side) > 0)
        .mapToDouble(entry -> Math.min(NO_WAY, roads.walk(entry.getKey(), tile) / BLOCKS_PER_POINT))
        .min()
        .orElse(0);
  }

  private double assaultScore(Conquest conquest, Map<Tile, Headcount> standing, Tile tile) {
    var count = standing.getOrDefault(tile, Headcount.NOBODY);
    var friends = tile.neighbours().stream().filter(next -> conquest.holds(side, next)).count();
    return PROGRESS * conquest.progress(tile)
        + (assaulting.contains(tile) ? STICKY : 0)
        + friends
        + Math.min(count.of(side), SQUAD)
        - 0.7 * count.of(side.other())
        - walk(standing, tile)
        - 0.3 * centrality(conquest, tile);
  }

  /** How far {@code tile} is from the middle of the battlefield's width, in chunks. */
  private static double centrality(Conquest conquest, Tile tile) {
    var middle = conquest.tiles().stream().mapToInt(Tile::z).average().orElse(0);
    return Math.abs(tile.z() - middle);
  }

  private static List<Tile> ranked(
      List<Tile> tiles, java.util.function.ToDoubleFunction<Tile> score) {
    return tiles.stream()
        .map(tile -> new Scored(tile, score.applyAsDouble(tile)))
        .sorted(Comparator.comparingDouble(Scored::score).reversed())
        .map(Scored::tile)
        .toList();
  }
}
