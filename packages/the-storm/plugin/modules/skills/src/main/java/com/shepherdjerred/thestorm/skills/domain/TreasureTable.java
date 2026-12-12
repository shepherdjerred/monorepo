package com.shepherdjerred.thestorm.skills.domain;

import java.util.List;
import java.util.Optional;
import java.util.random.RandomGenerator;

/** Deterministic treasure drop tables for Excavation and Fishing. */
public final class TreasureTable {

  private static final List<WeightedEntry> EXCAVATION_ENTRIES =
      List.of(
          new WeightedEntry(0, 30, new TreasureDrop("iron_nugget", 3, DropKind.MATERIAL)),
          new WeightedEntry(25, 25, new TreasureDrop("gold_nugget", 3, DropKind.MATERIAL)),
          new WeightedEntry(50, 18, new TreasureDrop("amethyst_shard", 1, DropKind.MATERIAL)),
          new WeightedEntry(100, 14, new TreasureDrop("emerald", 1, DropKind.MATERIAL)),
          new WeightedEntry(
              100, 12, new TreasureDrop("enchanted_book", 1, DropKind.ENCHANTED_BOOK)),
          new WeightedEntry(200, 10, new TreasureDrop("diamond", 1, DropKind.MATERIAL)),
          new WeightedEntry(250, 8, new TreasureDrop("spell_scroll", 1, DropKind.SPELL_SCROLL)),
          new WeightedEntry(500, 3, new TreasureDrop("spellbook", 1, DropKind.SPELLBOOK)),
          new WeightedEntry(500, 5, new TreasureDrop("storm_shard", 1, DropKind.STORM_SHARD)));

  private static final List<WeightedEntry> FISHING_ENTRIES =
      List.of(
          new WeightedEntry(0, 30, new TreasureDrop("prismarine_crystals", 2, DropKind.MATERIAL)),
          new WeightedEntry(0, 28, new TreasureDrop("gold_nugget", 4, DropKind.MATERIAL)),
          new WeightedEntry(50, 20, new TreasureDrop("nautilus_shell", 1, DropKind.MATERIAL)),
          new WeightedEntry(
              100, 16, new TreasureDrop("enchanted_book", 1, DropKind.ENCHANTED_BOOK)),
          new WeightedEntry(150, 12, new TreasureDrop("emerald", 2, DropKind.MATERIAL)),
          new WeightedEntry(250, 10, new TreasureDrop("spell_scroll", 1, DropKind.SPELL_SCROLL)),
          new WeightedEntry(500, 3, new TreasureDrop("spellbook", 1, DropKind.SPELLBOOK)),
          new WeightedEntry(350, 6, new TreasureDrop("heart_of_the_sea", 1, DropKind.MATERIAL)),
          new WeightedEntry(500, 6, new TreasureDrop("storm_shard", 1, DropKind.STORM_SHARD)));

  private TreasureTable() {}

  /** Category of treasure rolled from Excavation or Fishing. */
  public enum DropKind {
    MATERIAL,
    ENCHANTED_BOOK,
    SPELL_SCROLL,
    SPELLBOOK,
    STORM_SHARD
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

  /** Rolls an Excavation treasure drop for {@code level}; {@code boosted} doubles trigger odds. */
  public static Optional<TreasureDrop> rollExcavation(
      int level, boolean boosted, RandomGenerator rng) {
    SkillPerks.valid(level);
    double chance = 0.02 + level / 12_500.0;
    if (boosted) {
      chance = Math.min(0.40, chance * 2.0);
    }
    return rollFrom(EXCAVATION_ENTRIES, level, chance, rng);
  }

  /** Rolls a Fishing treasure drop for {@code level}; {@code boosted} increases trigger odds. */
  public static Optional<TreasureDrop> rollFishing(
      int level, boolean boosted, RandomGenerator rng) {
    SkillPerks.valid(level);
    double chance = 0.05 + level / 5000.0;
    if (boosted) {
      chance = Math.min(0.60, chance * 1.6);
    }
    return rollFrom(FISHING_ENTRIES, level, chance, rng);
  }

  private static Optional<TreasureDrop> rollFrom(
      List<WeightedEntry> table, int level, double triggerChance, RandomGenerator rng) {
    if (rng.nextDouble() >= triggerChance) {
      return Optional.empty();
    }
    int totalWeight = 0;
    for (var entry : table) {
      if (level >= entry.minLevel()) {
        totalWeight += entry.weight();
      }
    }
    if (totalWeight <= 0) {
      return Optional.empty();
    }
    int pick = rng.nextInt(totalWeight);
    int cursor = 0;
    for (var entry : table) {
      if (level >= entry.minLevel()) {
        cursor += entry.weight();
        if (pick < cursor) {
          return Optional.of(entry.drop());
        }
      }
    }
    return Optional.empty();
  }

  private record WeightedEntry(int minLevel, int weight, TreasureDrop drop) {}
}
