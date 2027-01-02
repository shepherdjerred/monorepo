package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;

/** A side against a field of 6 by 6 chunks; who stands where is made up. */
abstract class Maneuvers {

  static final WarConfig.Squads RULES = new WarConfig.Squads(5, 6, 0.75, 0.5);
  static final double STEP = 0.25;
  static final Tile CAMP = new Tile(-1, 2);

  final War war = new War(Plain.field(5), new Army(50, 20), new Army(50, 20), 600);
  final Map<UUID, Tile> bots = new LinkedHashMap<>();
  final Map<Tile, Integer> enemies = new HashMap<>();
  final Map<UUID, Tile> players = new LinkedHashMap<>();
  static final UUID PLAYER = new UUID(1, 0);
  Commander commander = new Commander(Side.ATTACKERS, Plain.FLAT, RULES);

  /** One of each column's enemies, so no chunk is free for the taking. */
  @BeforeEach
  void defend() {
    for (var z = 0; z < 6; z++) enemies.put(new Tile(0, z), 2);
  }

  void raise(int count) {
    raise(count, Plain.FLAT);
  }

  void raise(int count, Roads roads) {
    commander = new Commander(Side.ATTACKERS, roads, RULES);
    for (var n = 0; n < count; n++) {
      commander.enlist(bot(n), n % 4 == 3);
      bots.put(bot(n), CAMP);
    }
  }

  static UUID bot(int number) {
    return new UUID(0, number);
  }

  List<Task> plan() {
    var standing = new HashMap<Tile, Headcount>();
    enemies.forEach((tile, count) -> standing.put(tile, new Headcount(0, count)));
    return commander.plan(new Scene(war, standing, bots, players), STEP).tasks();
  }

  List<Task> plan(double seconds) {
    var tasks = plan();
    for (var n = STEP; n < seconds; n += STEP) tasks = plan();
    return tasks;
  }

  /** Puts everybody where they were told to go. */
  void march(List<Task> tasks) {
    for (var task : tasks) task.bots().forEach(bot -> bots.replace(bot, task.tile()));
  }

  static List<Task> doing(List<Task> tasks, Job job) {
    return tasks.stream().filter(task -> task.job() == job).toList();
  }

  /** Who is in which squad, always in the same order. */
  static Map<Integer, Set<UUID>> squads(List<Task> tasks) {
    return tasks.stream()
        .collect(
            Collectors.groupingBy(
                task -> task.order().squad(),
                Collectors.flatMapping(
                    task -> task.bots().stream(), Collectors.toCollection(TreeSet::new))));
  }

  /** Whether a push begins while all but the {@code stuck} go where they are told. */
  boolean goesIn(double seconds, Set<UUID> stuck) {
    for (var n = 0.0; n < seconds; n += STEP) {
      var tasks = plan();
      var going = going(tasks);
      if (going > 0) {
        assertThat(going).isGreaterThan(2);
        return true;
      }
      walk(tasks, stuck);
    }
    return false;
  }

  /** Puts everybody but the {@code stuck} where they were told to go. */
  void walk(List<Task> tasks, Set<UUID> stuck) {
    for (var task : tasks) {
      task.bots().stream()
          .filter(bot -> !stuck.contains(bot))
          .forEach(bot -> bots.replace(bot, task.tile()));
    }
  }

  long going(List<Task> tasks) {
    return doing(tasks, Job.TAKE).stream()
        .flatMap(task -> task.bots().stream())
        .filter(bots::containsKey)
        .count();
  }

  /** Has the army send everybody it has, and lose {@code fallen} of them. */
  void spend(int count, UUID... fallen) {
    var army = war.army(Side.ATTACKERS);
    while (army.waiting() > 0) {
      army.send();
      if (army.live() > count) army.lose();
    }
    for (var bot : fallen) {
      army.lose();
      bots.remove(bot);
    }
  }
}
