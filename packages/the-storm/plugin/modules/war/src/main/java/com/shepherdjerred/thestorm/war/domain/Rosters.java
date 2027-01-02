package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.jspecify.annotations.Nullable;

/**
 * Who is in which of a side's squads. That only changes when players come, whom those nearest to
 * them go along with, or go; when a squad cannot come together any more or has become big enough
 * for two; and once the army has nobody left to send, when what remains of its squads comes
 * together in fewer.
 */
final class Rosters {

  private final Footing footing;
  private final WarConfig.Squads rules;
  private final Map<UUID, Boolean> archers = new LinkedHashMap<>();
  private final Companions companions;
  private List<Squad> squads = List.of();
  private int dealt;

  Rosters(Footing footing, WarConfig.Squads rules) {
    this.footing = footing;
    this.rules = rules;
    companions = new Companions(footing.roads(), rules);
  }

  void enlist(UUID bot, boolean archer) {
    archers.put(bot, archer);
  }

  List<Squad> squads() {
    return squads;
  }

  /** The players' own squads, which are not among the others. */
  Companions companions() {
    return companions;
  }

  /** Brings the squads up to date, {@code seconds} later, with who is left and whom to follow. */
  void update(Scene scene, Army army, double seconds) {
    if (squads.isEmpty()) deal();
    for (var bots : companions.follow(scene, seconds)) form(bots, Cause.LEADERLESS);
    if (companions.wanted(scene)) accompany(scene);
    if (army.waiting() == 0) close(scene);
    join();
    split(scene);
    // A squad is whole with five as long as there are five for all of them, even if it has fewer.
    // With fewer left than that, everybody there is makes it whole, so that it still goes in.
    var left = squads.stream().mapToInt(Rosters::size).sum();
    for (var squad : squads) squad.whole(Math.min(rules.size(), left));
  }

  private void deal() {
    var count = Math.max(1, Math.round((float) archers.size() / rules.size()));
    var next = new ArrayList<Squad>();
    for (var n = 0; n < count; n++) next.add(new Squad(dealt++, footing, rules));
    // So that every squad gets its share of archers.
    var dealing = archersFirst(archers.keySet());
    for (var n = 0; n < dealing.size(); n++) next.get(n % count).roster().add(dealing.get(n));
    squads = next;
  }

  /** Gives each player a squad of those nearest to them, out of the others. */
  private void accompany(Scene scene) {
    var others = new LinkedHashSet<UUID>();
    for (var squad : squads) others.addAll(squad.roster());
    var freed = companions.gather(scene, others);
    for (var squad : squads) {
      squad.dismiss(squad.roster().stream().filter(bot -> !others.contains(bot)).toList());
    }
    if (!freed.isEmpty()) form(freed, Cause.LEADERLESS);
  }

  private void form(Collection<UUID> bots, Cause cause) {
    var squad = new Squad(dealt++, footing, rules);
    squad.release(cause);
    squad.roster().addAll(bots);
    squads = Stream.concat(squads.stream(), Stream.of(squad)).toList();
  }

  /** Strikes off those who will not be back. */
  private void close(Scene scene) {
    companions.close(scene.bots().keySet());
    for (var squad : squads) squad.roster().retainAll(scene.bots().keySet());
  }

  /** Has squads too small to go on alone join others. */
  private void join() {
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
    var bots = archersFirst(squad.roster());
    var others = IntStream.range(0, bots.size()).filter(n -> n % 2 == 1).mapToObj(bots::get);
    var leaving = others.toList();
    squad.dismiss(leaving);
    form(leaving, Cause.SPLIT);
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
