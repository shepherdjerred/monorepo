package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import org.jspecify.annotations.Nullable;

/**
 * Who is in which of a side's squads. That only changes when players come or go, whom a share of
 * the side keeps company, when a squad cannot come together any more or has become big enough for
 * two, and once the army has nobody left to send, when what remains of its squads comes together in
 * fewer.
 */
final class Rosters {

  /** How much of a side goes along with its players. */
  private static final double FOLLOW_SHARE = 0.4;

  private final Roads roads;
  private final WarConfig.Squads rules;
  private final Map<UUID, Boolean> archers = new LinkedHashMap<>();
  private final Set<UUID> escorts = new LinkedHashSet<>();
  private List<Squad> squads = List.of();
  private int dealt;

  Rosters(Roads roads, WarConfig.Squads rules) {
    this.roads = roads;
    this.rules = rules;
  }

  void enlist(UUID bot, boolean archer) {
    archers.put(bot, archer);
  }

  List<Squad> squads() {
    return squads;
  }

  /** Those who keep the side's players company. */
  Set<UUID> escorts() {
    return escorts;
  }

  /** Brings the squads up to date with who is left and whether anybody is to be followed. */
  void update(Scene scene, Army army) {
    if (squads.isEmpty() || escorts.isEmpty() != scene.players().isEmpty()) deal(scene);
    if (army.waiting() == 0) close(scene);
    split(scene);
    // A squad is whole with five as long as there are five for all of them, even if it has fewer.
    // With fewer left than that, everybody there is makes it whole, so that it still goes in.
    var left = squads.stream().mapToInt(Rosters::size).sum();
    for (var squad : squads) squad.whole(Math.min(rules.size(), left));
  }

  private void deal(Scene scene) {
    var bots = new ArrayList<>(archers.keySet());
    escorts.clear();
    if (!scene.players().isEmpty()) {
      bots.sort(Comparator.comparingDouble(bot -> walk(scene, bot)));
      var following = (int) Math.ceil(bots.size() * FOLLOW_SHARE);
      escorts.addAll(bots.subList(0, following));
      bots.subList(0, following).clear();
    }
    var count = Math.max(1, Math.round((float) bots.size() / rules.size()));
    var next = new ArrayList<Squad>();
    for (var n = 0; n < count; n++) next.add(new Squad(dealt++, rules));
    // So that every squad gets its share of archers.
    var dealing = archersFirst(bots);
    for (var n = 0; n < dealing.size(); n++) next.get(n % count).roster().add(dealing.get(n));
    squads = next;
  }

  private double walk(Scene scene, UUID bot) {
    var at = scene.bots().get(bot);
    if (at == null) return Double.MAX_VALUE;
    return scene.players().stream().mapToDouble(tile -> roads.walk(at, tile)).min().orElse(0);
  }

  /** Strikes off those who will not be back, and joins squads too small to go on alone. */
  private void close(Scene scene) {
    escorts.retainAll(scene.bots().keySet());
    for (var squad : squads) squad.roster().retainAll(scene.bots().keySet());
    while (squads.size() > 1) {
      var least = squads.stream().min(Comparator.comparingInt(Rosters::size)).orElseThrow();
      if (size(least) >= least()) return;
      merge(least);
    }
  }

  /** The fewest who make a squad worth having. */
  private int least() {
    return rules.size() - 1;
  }

  /**
   * Makes two squads of each that is big enough, which it is after another has joined it. They must
   * be together: a squad that joined another because its own were stuck all over the place would
   * only be stuck again.
   */
  private void split(Scene scene) {
    for (var squad : List.copyOf(squads)) {
      var middle = squad.where(scene);
      if (squad.pushing() || middle.isEmpty()) continue;
      var near =
          squad.living(scene).stream()
              .filter(bot -> beside(middle.orElseThrow(), scene.bots().get(bot)))
              .count();
      if (near >= 2L * least()) halve(squad);
    }
  }

  private static boolean beside(Tile middle, @Nullable Tile at) {
    return at != null && (middle.equals(at) || middle.neighbours().contains(at));
  }

  /** Every other one of {@code squad} makes up a new one, its archers shared out too. */
  private void halve(Squad squad) {
    var other = new Squad(dealt++, rules);
    other.release(Cause.SPLIT);
    var bots = archersFirst(squad.roster());
    for (var n = 1; n < bots.size(); n += 2) other.roster().add(bots.get(n));
    squad.roster().removeAll(other.roster());
    squads = Stream.concat(squads.stream(), Stream.of(other)).toList();
  }

  private List<UUID> archersFirst(Collection<UUID> bots) {
    return bots.stream()
        .sorted(Comparator.comparing(bot -> !archers.getOrDefault(bot, false)))
        .toList();
  }

  private static int size(Squad squad) {
    return squad.roster().size();
  }

  /** Has everybody in {@code squad} join the smallest other one, if there is one. */
  void merge(Squad squad) {
    var rest = squads.stream().filter(other -> !other.equals(squad)).toList();
    rest.stream()
        .min(Comparator.comparingInt(Rosters::size))
        .ifPresent(other -> {
          other.roster().addAll(squad.roster());
          squads = rest;
        });
  }
}
