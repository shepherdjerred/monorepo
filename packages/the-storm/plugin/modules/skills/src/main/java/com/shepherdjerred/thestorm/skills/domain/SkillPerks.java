package com.shepherdjerred.thestorm.skills.domain;

/** Small, bounded passive effects and scaling formulas on top of persistent skill levels. */
public final class SkillPerks {

  private SkillPerks() {}

  /** Gathering and Fishing can yield one extra natural drop, up to a 25% chance. */
  public static double extraDropChance(int level) {
    valid(level);
    return level / 4000.0;
  }

  /** Combat skills add at most 10% damage against eligible mobs. */
  public static double combatDamageMultiplier(int level) {
    valid(level);
    return 1.0 + level / 10_000.0;
  }

  /** Acrobatics reduces fall damage by at most 25%. */
  public static double fallDamageMultiplier(int level) {
    valid(level);
    return 1.0 - level / 4000.0;
  }

  /** Swords rupture bleed proc chance, up to 25%. */
  public static double bleedChance(int level) {
    valid(level);
    return level / 4000.0;
  }

  /** Swords rupture bleed duration in ticks (2 to 6). */
  public static int bleedTicks(int level) {
    valid(level);
    return 2 + level / 250;
  }

  /** Axes and Archery critical strike chance, up to 20%. */
  public static double critChance(int level) {
    valid(level);
    return level / 5000.0;
  }

  /** Acrobatics combat dodge chance, up to 20%. */
  public static double dodgeChance(int level) {
    valid(level);
    return level / 5000.0;
  }

  /** Acrobatics graceful roll trigger chance, up to 50%. */
  public static double rollChance(int level) {
    valid(level);
    return level / 2000.0;
  }

  /** Archery arrow retrieval chance on hit, up to 50%. */
  public static double arrowRetrievalChance(int level) {
    valid(level);
    return level / 2000.0;
  }

  /** Mining thermal pick / Smelting auto-smelt chance, up to 25%. */
  public static double autoSmeltChance(int level) {
    valid(level);
    return level / 4000.0;
  }

  /** Smelting second-smelt double output chance, up to 25%. */
  public static double doubleSmeltChance(int level) {
    valid(level);
    return level / 4000.0;
  }

  /** Alchemy brewing stand speed multiplier, from 1.0x to 2.0x. */
  public static double brewingSpeedMultiplier(int level) {
    valid(level);
    return 1.0 + level / 1000.0;
  }

  /** Salvage material recovery yield multiplier, from 0.50 to 1.00. */
  public static double salvageYieldMultiplier(int level) {
    valid(level);
    return 0.5 + level / 2000.0;
  }

  /** Repair Arcane Forging enchantment preservation chance, up to 50%. */
  public static double arcaneForgingKeepChance(int level) {
    valid(level);
    return level / 2000.0;
  }

  /** Salvage Arcane Salvage enchanted book extraction chance, up to 40%. */
  public static double arcaneSalvageChance(int level) {
    valid(level);
    return level / 2500.0;
  }

  /** Cooking extra saturation granted by cooked food, up to +4.0. */
  public static double cookingSaturationBonus(int level) {
    valid(level);
    return level / 250.0;
  }

  /** Exploration luck bonus for chests and structures, up to +2.0. */
  public static double explorationLuckBonus(int level) {
    valid(level);
    return level / 500.0;
  }

  /** Seafaring boat and swim speed multiplier, from 1.0x to 1.20x. */
  public static double seafaringSpeedMultiplier(int level) {
    valid(level);
    return 1.0 + level / 5000.0;
  }

  /** Seafaring underwater breath multiplier, from 1.0x to 1.50x. */
  public static double seafaringBreathMultiplier(int level) {
    valid(level);
    return 1.0 + level / 2000.0;
  }

  /** Trading villager emerald discount fraction, up to 20%. */
  public static double tradingDiscountFraction(int level) {
    valid(level);
    return level / 5000.0;
  }

  /** Trading bonus barter item chance, up to 25%. */
  public static double tradingBarterBonusChance(int level) {
    valid(level);
    return level / 4000.0;
  }

  static void valid(int level) {
    if (level < 0 || level > Experience.MAX_LEVEL) {
      throw new IllegalArgumentException("skill level must be between 0 and 1000");
    }
  }
}
