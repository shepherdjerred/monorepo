package com.shepherdjerred.thestorm.skills.domain;

import java.util.random.RandomGenerator;

/** Pure Salvage recovery, Arcane Salvage book extraction, and Storm-tier guard rules. */
public final class SalvageRules {

  public static final int STORM_SALVAGE_MIN_LEVEL = 500;
  public static final int STORM_REPAIR_MIN_LEVEL = 500;

  private SalvageRules() {}

  /** Input parameters for calculating recovered salvage material count. */
  public record SalvageInput(
      int baseIngredientCount, int remainingDurability, int maxDurability, int level) {

    public SalvageInput {
      if (baseIngredientCount <= 0) {
        throw new IllegalArgumentException(
            "baseIngredientCount must be positive: " + baseIngredientCount);
      }
      if (maxDurability <= 0) {
        throw new IllegalArgumentException("maxDurability must be positive: " + maxDurability);
      }
      if (remainingDurability < 0 || remainingDurability > maxDurability) {
        throw new IllegalArgumentException(
            "remainingDurability out of range: " + remainingDurability);
      }
      SkillPerks.valid(level);
    }

    public double durabilityRatio() {
      return (double) remainingDurability / (double) maxDurability;
    }
  }

  /** Whether {@code level} meets the minimum Salvage requirement for Storm-tier items. */
  public static boolean canSalvageStormItem(int level) {
    SkillPerks.valid(level);
    return level >= STORM_SALVAGE_MIN_LEVEL;
  }

  /** Whether {@code level} meets the minimum Repair requirement for Storm-tier items. */
  public static boolean canRepairStormItem(int level) {
    SkillPerks.valid(level);
    return level >= STORM_REPAIR_MIN_LEVEL;
  }

  /** Computes the number of base crafting ingredients recovered when salvaging an item. */
  public static int recoveredAmount(SalvageInput input) {
    return recoveredAmount(input.baseIngredientCount(), input.durabilityRatio(), input.level());
  }

  /** Computes recovered ingredients from base ingredient count, durability ratio, and level. */
  public static int recoveredAmount(int baseIngredientCount, double durabilityRatio, int level) {
    if (baseIngredientCount <= 0) {
      throw new IllegalArgumentException(
          "baseIngredientCount must be positive: " + baseIngredientCount);
    }
    if (durabilityRatio < 0.0 || durabilityRatio > 1.0 || Double.isNaN(durabilityRatio)) {
      throw new IllegalArgumentException("durabilityRatio must be in [0.0, 1.0]");
    }
    SkillPerks.valid(level);
    double raw = baseIngredientCount * durabilityRatio * SkillPerks.salvageYieldMultiplier(level);
    return Math.min(baseIngredientCount, (int) Math.floor(raw));
  }

  /** Arcane Salvage enchanted book extraction probability, boosted by Precision Strip. */
  public static double bookExtractionChance(int level, boolean boosted) {
    SkillPerks.valid(level);
    double base = SkillPerks.arcaneSalvageChance(level);
    return boosted ? Math.min(0.75, base + 0.15) : base;
  }

  /** Deterministic roll for whether Arcane Salvage extracts an enchanted book. */
  public static boolean extractEnchantedBook(int level, boolean boosted, RandomGenerator rng) {
    return rng.nextDouble() < bookExtractionChance(level, boosted);
  }
}
