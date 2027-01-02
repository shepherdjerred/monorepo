package com.shepherdjerred.thestorm.landmarks.domain.loot;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.random.RandomGenerator;

/**
 * Every loot table in Skylands, from {@code landmarks/loot.json}.
 *
 * @param worth what one of each item is worth in shards, only to compare the tables
 * @param tables the tables by name
 * @param rewards what the vault of each landmark with an event pays
 * @param containers the table of each kind of container, by kind of structure. A container that is
 *     not listed stays an ordinary empty one.
 */
public record LootFile(
    Map<String, Double> worth,
    Map<String, List<Roll>> tables,
    Map<String, Reward> rewards,
    Map<String, Map<String, String>> containers) {

  /**
   * What a vault pays, as names of tables.
   *
   * @param first for a player's first win at a site
   * @param again for every later win there
   * @param guide whether it also gives a compass to a landmark the player has never won
   */
  public record Reward(String first, String again, boolean guide) {}

  /** Draws between {@code min} and {@code max} times from the same entries. */
  public record Roll(int min, int max, List<Entry> entries) {
    public Roll {
      entries = List.copyOf(entries);
      Checks.that(min >= 0 && max >= min && max >= 1, "a roll needs 0 <= min <= max, max >= 1");
      Checks.that(!entries.isEmpty(), "a roll needs entries");
    }

    private int weight() {
      return entries.stream().mapToInt(Entry::weight).sum();
    }

    private Entry draw(RandomGenerator random) {
      var left = random.nextInt(weight());
      for (var entry : entries) {
        left -= entry.weight();
        if (left < 0) return entry;
      }
      throw new IllegalStateException("the weights add up to more than their sum");
    }
  }

  public record Entry(String item, int weight, int min, int max) {
    public Entry {
      var prize = Prize.of(item);
      Checks.that(weight >= 1, "weight must be at least 1");
      if (prize.kind() == Prize.Kind.NOTHING) {
        Checks.that(min == 0 && max == 0, "nothing has the amount 0");
      } else {
        Checks.that(min >= 1 && max >= min && max <= 64, "amounts must be 1 to 64");
      }
    }
  }

  public LootFile {
    worth = Map.copyOf(worth);
    tables = Map.copyOf(tables);
    rewards = Map.copyOf(rewards);
    containers = Map.copyOf(containers);
    for (var table : tables.entrySet()) {
      for (var roll : table.getValue()) {
        for (var entry : roll.entries()) {
          Checks.that(
              entry.item().equals("nothing") || worth.containsKey(entry.item()),
              table.getKey() + " gives " + entry.item() + ", which has no worth");
        }
      }
    }
    for (var reward : rewards.values()) {
      known(tables, reward.first());
      known(tables, reward.again());
    }
    for (var table : containers.values().stream().flatMap(c -> c.values().stream()).toList()) {
      known(tables, table);
    }
  }

  private static void known(Map<String, List<Roll>> tables, String table) {
    Checks.that(tables.containsKey(table), "no loot table is called " + table);
  }

  /** Draws from a table. Equal prizes are put together. */
  public List<Loot> roll(String table, RandomGenerator random) {
    var won = new TreeMap<String, Integer>();
    for (var roll : rolls(table)) {
      var times = roll.min() + random.nextInt(roll.max() - roll.min() + 1);
      for (var k = 0; k < times; k++) {
        var entry = roll.draw(random);
        if (entry.max() == 0) continue;
        won.merge(
            entry.item(),
            entry.min() + random.nextInt(entry.max() - entry.min() + 1),
            Integer::sum);
      }
    }
    var out = new ArrayList<Loot>();
    won.forEach((item, amount) -> out.add(new Loot(Prize.of(item), amount)));
    return List.copyOf(out);
  }

  /** How many of each item a table gives on average. */
  public Map<String, Double> expected(String table) {
    var out = new TreeMap<String, Double>();
    for (var roll : rolls(table)) {
      var times = (roll.min() + roll.max()) / 2.0;
      for (var entry : roll.entries()) {
        if (entry.max() == 0) continue;
        var each = (entry.min() + entry.max()) / 2.0 * entry.weight() / roll.weight();
        out.merge(entry.item(), times * each, Double::sum);
      }
    }
    return out;
  }

  /** What a table gives on average, in shards. */
  public double value(String table) {
    return expected(table).entrySet().stream()
        .mapToDouble(item -> item.getValue() * worth.getOrDefault(item.getKey(), 0.0))
        .sum();
  }

  private List<Roll> rolls(String table) {
    var rolls = tables.get(table);
    if (rolls == null) throw new IllegalArgumentException("no loot table is called " + table);
    return rolls;
  }
}
