package com.shepherdjerred.thestorm.skills.domain;

/** Strict repository-owned settings for skill progression. */
public record SkillsConfig(
    int leaderboardSize,
    int acrobaticsCooldownSeconds,
    XpMultipliersConfig multipliers,
    XpValuesConfig xpValues) {

  public SkillsConfig {
    if (leaderboardSize < 1 || leaderboardSize > 50) {
      throw new IllegalArgumentException("leaderboardSize must be between 1 and 50");
    }
    if (acrobaticsCooldownSeconds < 1 || acrobaticsCooldownSeconds > 3600) {
      throw new IllegalArgumentException("acrobaticsCooldownSeconds must be between 1 and 3600");
    }
  }

  /** Baseline values matching the repository's {@code skills.yml}. */
  public static SkillsConfig defaults() {
    return new SkillsConfig(
        10,
        60,
        new XpMultipliersConfig(0.25, 0.15, 0.04, 0.25, 0.15),
        new XpValuesConfig(
            new GatheringXpConfig(new MiningXpConfig(15, 30, 80), 12, 4, 8),
            new CombatXpConfig(8, 16, 120, 25),
            new CraftXpConfig(25, 6, 20, 8),
            new AdventureXpConfig(20, 10, 24, new TravelXpConfig(12, 10, 15))));
  }

  /** Contextual XP multipliers and additive bonuses. */
  public record XpMultipliersConfig(
      double arenaXpMultiplier,
      double wildernessBonus,
      double trackTierBonus,
      double beginnerBonus,
      double mobLevelBonus) {

    public XpMultipliersConfig {
      requireBounded("arenaXpMultiplier", arenaXpMultiplier, 0.0, 2.0);
      requireBounded("wildernessBonus", wildernessBonus, 0.0, 5.0);
      requireBounded("trackTierBonus", trackTierBonus, 0.0, 5.0);
      requireBounded("beginnerBonus", beginnerBonus, 0.0, 5.0);
      requireBounded("mobLevelBonus", mobLevelBonus, 0.0, 5.0);
    }
  }

  /** Base XP awards grouped by skill category. */
  public record XpValuesConfig(
      GatheringXpConfig gathering,
      CombatXpConfig combat,
      CraftXpConfig craft,
      AdventureXpConfig adventure) {}

  /** Base XP for gathering blocks. */
  public record GatheringXpConfig(
      MiningXpConfig mining, int woodcuttingLog, int excavationBlock, int herbalismHarvest) {
    public GatheringXpConfig {
      requirePositiveXp("woodcuttingLog", woodcuttingLog);
      requirePositiveXp("excavationBlock", excavationBlock);
      requirePositiveXp("herbalismHarvest", herbalismHarvest);
    }
  }

  /** Tiered base XP for mining ores. */
  public record MiningXpConfig(int commonOre, int rareOre, int ancientDebris) {
    public MiningXpConfig {
      requirePositiveXp("commonOre", commonOre);
      requirePositiveXp("rareOre", rareOre);
      requirePositiveXp("ancientDebris", ancientDebris);
    }
  }

  /** Tiered base XP for combat kills and taming. */
  public record CombatXpConfig(int passiveMob, int hostileMob, int bossMob, int tamingBond) {
    public CombatXpConfig {
      requirePositiveXp("passiveMob", passiveMob);
      requirePositiveXp("hostileMob", hostileMob);
      requirePositiveXp("bossMob", bossMob);
      requirePositiveXp("tamingBond", tamingBond);
    }
  }

  /** Base XP for crafting and utility activities. */
  public record CraftXpConfig(int alchemyBrew, int smeltingItem, int salvageItem, int cookingMeal) {
    public CraftXpConfig {
      requirePositiveXp("alchemyBrew", alchemyBrew);
      requirePositiveXp("smeltingItem", smeltingItem);
      requirePositiveXp("salvageItem", salvageItem);
      requirePositiveXp("cookingMeal", cookingMeal);
    }
  }

  /** Base XP for adventure, fishing, and arcane activities. */
  public record AdventureXpConfig(
      int fishingCatch, int acrobaticsRoll, int arcanaEnchant, TravelXpConfig travel) {
    public AdventureXpConfig {
      requirePositiveXp("fishingCatch", fishingCatch);
      requirePositiveXp("acrobaticsRoll", acrobaticsRoll);
      requirePositiveXp("arcanaEnchant", arcanaEnchant);
    }
  }

  /** Base XP for exploration, seafaring, and trading activities. */
  public record TravelXpConfig(int explorationChunk, int seafaringVoyage, int tradingDeal) {
    public TravelXpConfig {
      requirePositiveXp("explorationChunk", explorationChunk);
      requirePositiveXp("seafaringVoyage", seafaringVoyage);
      requirePositiveXp("tradingDeal", tradingDeal);
    }
  }

  private static void requireBounded(String name, double value, double min, double max) {
    if (!Double.isFinite(value) || value < min || value > max) {
      throw new IllegalArgumentException(name + " must be between " + min + " and " + max);
    }
  }

  private static void requirePositiveXp(String name, int value) {
    if (value < 1 || value > 10_000) {
      throw new IllegalArgumentException(name + " must be between 1 and 10000");
    }
  }
}
