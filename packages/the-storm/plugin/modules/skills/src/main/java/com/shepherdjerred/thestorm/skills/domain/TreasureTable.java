package com.shepherdjerred.thestorm.skills.domain;

import java.util.List;
import java.util.Optional;
import java.util.random.RandomGenerator;

/**
 * What one skill digs or fishes up besides the usual.
 *
 * @param chance how often there is anything at all
 * @param entries what it can be, each as likely as its weight among those the level allows
 */
public record TreasureTable(Chance chance, List<Entry> entries) {

  public TreasureTable {
    entries = List.copyOf(entries);
    if (entries.stream().noneMatch(entry -> entry.level() == 0)) {
      throw new IllegalArgumentException("a treasure table needs an entry from level 0");
    }
  }

  /** Category of treasure rolled from Excavation or Fishing. */
  public enum DropKind {
    MATERIAL,
    ENCHANTED_BOOK,
    SPELL_SCROLL,
    SPELLBOOK,
    STORM_SHARD;

    /** Whether this is one of the finds a world can make rarer. */
    public boolean rare() {
      return this == SPELLBOOK || this == STORM_SHARD;
    }
  }

  /** A pure treasure drop descriptor ready for Paper item materialization. */
  public record TreasureDrop(String itemKey, int amount, DropKind kind) {
    public TreasureDrop {
      if (itemKey.isBlank()) {
        throw new IllegalArgumentException("itemKey must not be blank");
      }
      if (amount <= 0) {
        throw new IllegalArgumentException("amount must be positive: " + amount);
      }
    }
  }

  /**
   * How often a roll finds anything.
   *
   * @param base the chance at level 0
   * @param perLevel how much every level adds
   * @param boost what an active ability multiplies the chance by
   * @param boostedMost the highest chance an active ability can reach
   */
  public record Chance(double base, double perLevel, double boost, double boostedMost) {
    public Chance {
      if (!(base >= 0 && perLevel >= 0 && boost >= 1)) {
        throw new IllegalArgumentException(
            "base and perLevel must not be negative, and boost must be at least 1");
      }
      if (!(boostedMost > 0 && boostedMost <= 1)) {
        throw new IllegalArgumentException("boostedMost must be above 0 and at most 1");
      }
    }

    double at(int level, boolean boosted) {
      var usual = base + level * perLevel;
      return boosted ? Math.min(boostedMost, usual * boost) : usual;
    }
  }

  /**
   * One thing that can be found.
   *
   * @param level the lowest skill level that finds it
   * @param weight how likely it is beside the other entries
   */
  public record Entry(int level, int weight, TreasureDrop drop) {
    public Entry {
      SkillPerks.valid(level);
      if (weight < 1) {
        throw new IllegalArgumentException("weight must be at least 1 but was " + weight);
      }
    }
  }

  /**
   * Rolls once.
   *
   * @param level the player's level in the skill
   * @param boosted whether an ability that helps is active
   * @return what was found, or empty
   */
  public Optional<TreasureDrop> roll(int level, boolean boosted, RandomGenerator random) {
    SkillPerks.valid(level);
    if (random.nextDouble() >= chance.at(level, boosted)) {
      return Optional.empty();
    }
    var open = entries.stream().filter(entry -> level >= entry.level()).toList();
    var left = random.nextInt(open.stream().mapToInt(Entry::weight).sum());
    for (var entry : open) {
      left -= entry.weight();
      if (left < 0) return Optional.of(entry.drop());
    }
    throw new IllegalStateException("weights do not add up");
  }
}
