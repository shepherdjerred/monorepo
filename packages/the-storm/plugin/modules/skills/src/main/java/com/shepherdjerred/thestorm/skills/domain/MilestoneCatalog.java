package com.shepherdjerred.thestorm.skills.domain;

import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Pure catalog of skill-tier and power-level milestones, their celebration tiers, and reward
 * payouts.
 */
public final class MilestoneCatalog {

  /** Visual and broadcast intensity for a newly reached milestone. */
  public enum CelebrationTier {
    PERSONAL,
    SERVER,
    GRANDMASTER
  }

  /** One item grant inside a milestone gift chest. */
  public record RewardItem(
      String itemKey, int amount, boolean stormShard, boolean spellScroll, boolean spellbook) {
    public RewardItem {
      if (itemKey.isBlank()) {
        throw new IllegalArgumentException("itemKey must not be blank");
      }
      if (amount <= 0) {
        throw new IllegalArgumentException("amount must be positive: " + amount);
      }
    }

    public static RewardItem material(String itemKey, int amount) {
      return new RewardItem(itemKey, amount, false, false, false);
    }

    public static RewardItem stormShards(int amount) {
      return new RewardItem("storm_shard", amount, true, false, false);
    }

    public static RewardItem spellScrolls(int amount) {
      return new RewardItem("spell_scroll", amount, false, true, false);
    }

    public static RewardItem discoveryBook() {
      return new RewardItem("spellbook", 1, false, false, true);
    }
  }

  /** Combined currency and item contents of a milestone gift chest. */
  public record RewardPayout(long crystals, List<RewardItem> items) {
    public RewardPayout {
      if (crystals < 0) {
        throw new IllegalArgumentException("crystals must be nonnegative: " + crystals);
      }
      items = List.copyOf(items);
    }
  }

  /** Immutable definition of one claimable skill or power-level milestone. */
  public record MilestoneReward(
      String key, String title, CelebrationTier tier, RewardPayout payout) {
    public MilestoneReward {
      if (key.isBlank()) {
        throw new IllegalArgumentException("key must not be blank");
      }
      if (title.isBlank()) {
        throw new IllegalArgumentException("title must not be blank");
      }
    }

    public long crystals() {
      return payout.crystals();
    }

    public List<RewardItem> items() {
      return payout.items();
    }
  }

  private record SkillEntry(int level, MilestoneReward reward) {}

  private record PowerEntry(int powerLevel, MilestoneReward reward) {}

  public static final List<Integer> SKILL_THRESHOLDS = List.of(50, 100, 250, 500, 750, 1000);
  public static final List<Integer> POWER_THRESHOLDS =
      List.of(500, 1000, 2500, 5000, 10000, 15000, 20000);

  private static final Map<Skill, String> THEMED_MATERIALS =
      Map.ofEntries(
          Map.entry(Skill.MINING, "raw_iron"),
          Map.entry(Skill.WOODCUTTING, "oak_log"),
          Map.entry(Skill.EXCAVATION, "clay_ball"),
          Map.entry(Skill.HERBALISM, "wheat"),
          Map.entry(Skill.FISHING, "cooked_cod"),
          Map.entry(Skill.SWORDS, "iron_ingot"),
          Map.entry(Skill.AXES, "iron_ingot"),
          Map.entry(Skill.UNARMED, "iron_ingot"),
          Map.entry(Skill.ARCHERY, "arrow"),
          Map.entry(Skill.TAMING, "bone"),
          Map.entry(Skill.REPAIR, "coal"),
          Map.entry(Skill.SMELTING, "coal"),
          Map.entry(Skill.ALCHEMY, "blaze_powder"),
          Map.entry(Skill.SALVAGE, "gold_nugget"),
          Map.entry(Skill.COOKING, "cooked_beef"),
          Map.entry(Skill.ACROBATICS, "feather"),
          Map.entry(Skill.ARCANA, "lapis_lazuli"),
          Map.entry(Skill.EXPLORATION, "torch"),
          Map.entry(Skill.SEAFARING, "prismarine_shard"),
          Map.entry(Skill.TRADING, "emerald"));

  private static final List<MilestoneReward> ALL;
  private static final Map<String, MilestoneReward> BY_KEY;
  private static final Map<Skill, List<SkillEntry>> BY_SKILL;
  private static final List<PowerEntry> POWER_ENTRIES;
  private static final Map<String, MilestoneReward> LEGACY_BY_KEY = legacyCatalog();

  static {
    var all = new ArrayList<MilestoneReward>();
    var byKey = new LinkedHashMap<String, MilestoneReward>();
    var bySkill = new EnumMap<Skill, List<SkillEntry>>(Skill.class);
    for (var skill : Skill.values()) {
      var entries = buildSkillEntries(skill);
      bySkill.put(skill, List.copyOf(entries));
      for (var entry : entries) {
        register(all, byKey, entry.reward());
      }
    }
    var powerEntries = buildPowerEntries();
    for (var entry : powerEntries) {
      register(all, byKey, entry.reward());
    }
    ALL = List.copyOf(all);
    BY_KEY = Map.copyOf(byKey);
    BY_SKILL = Map.copyOf(bySkill);
    POWER_ENTRIES = List.copyOf(powerEntries);
  }

  private MilestoneCatalog() {}

  /** The item bundle and converted cash for a gift awarded before the cutover. */
  public static Optional<MilestoneReward> forClaim(
      MilestoneClaim claim, Optional<Instant> cutover) {
    if (cutover.filter(claim.awardedAt()::isBefore).isEmpty()) {
      return byKey(claim.milestoneKey());
    }
    return Optional.ofNullable(LEGACY_BY_KEY.get(claim.milestoneKey()));
  }

  // Saved claims lack an item schedule version, so keep both versions of the discovery rewards.
  private static Map<String, MilestoneReward> legacyCatalog() {
    var rewards = new LinkedHashMap<String, MilestoneReward>();
    for (var skill : Skill.values()) {
      for (var entry : legacySkillEntries(skill)) {
        rewards.put(entry.reward().key(), entry.reward());
      }
    }
    for (var entry : legacyPowerEntries()) {
      rewards.put(entry.reward().key(), entry.reward());
    }
    return Map.copyOf(rewards);
  }

  private static List<SkillEntry> legacySkillEntries(Skill skill) {
    String themeItem = themedMaterial(skill);
    return List.of(
        skillEntry(
            skill,
            50,
            CelebrationTier.PERSONAL,
            new RewardPayout(100L, List.of(RewardItem.material(themeItem, 8)))),
        skillEntry(
            skill,
            100,
            CelebrationTier.PERSONAL,
            new RewardPayout(
                200L, List.of(RewardItem.material(themeItem, 16), RewardItem.spellScrolls(1)))),
        skillEntry(
            skill,
            250,
            CelebrationTier.SERVER,
            new RewardPayout(
                600L,
                List.of(
                    RewardItem.material("diamond", 4),
                    RewardItem.spellScrolls(1),
                    RewardItem.discoveryBook()))),
        skillEntry(
            skill,
            500,
            CelebrationTier.SERVER,
            new RewardPayout(
                1600L, List.of(RewardItem.stormShards(1), RewardItem.spellScrolls(1)))),
        skillEntry(
            skill,
            750,
            CelebrationTier.SERVER,
            new RewardPayout(
                4000L, List.of(RewardItem.stormShards(2), RewardItem.spellScrolls(2)))),
        skillEntry(
            skill,
            1000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(
                10000L,
                List.of(
                    RewardItem.stormShards(5),
                    RewardItem.spellScrolls(3),
                    RewardItem.material("netherite_ingot", 1)))));
  }

  private static List<PowerEntry> legacyPowerEntries() {
    return List.of(
        powerEntry(
            500,
            CelebrationTier.PERSONAL,
            new RewardPayout(400L, List.of(RewardItem.spellScrolls(1)))),
        powerEntry(
            1000,
            CelebrationTier.SERVER,
            new RewardPayout(
                1000L,
                List.of(
                    RewardItem.stormShards(1),
                    RewardItem.spellScrolls(1),
                    RewardItem.discoveryBook()))),
        powerEntry(
            2500,
            CelebrationTier.SERVER,
            new RewardPayout(
                2000L, List.of(RewardItem.stormShards(2), RewardItem.spellScrolls(2)))),
        powerEntry(
            5000,
            CelebrationTier.SERVER,
            new RewardPayout(
                5000L, List.of(RewardItem.stormShards(3), RewardItem.spellScrolls(2)))),
        powerEntry(
            10000,
            CelebrationTier.SERVER,
            new RewardPayout(
                10000L, List.of(RewardItem.stormShards(5), RewardItem.spellScrolls(3)))),
        powerEntry(
            15000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(
                20000L, List.of(RewardItem.stormShards(8), RewardItem.spellScrolls(4)))),
        powerEntry(
            20000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(
                40000L,
                List.of(
                    RewardItem.stormShards(15),
                    RewardItem.spellScrolls(5),
                    RewardItem.material("netherite_ingot", 4)))));
  }

  /** Every defined skill and power-level milestone reward. */
  public static List<MilestoneReward> all() {
    return ALL;
  }

  /** Looks up a milestone reward by its stable persistence key. */
  public static Optional<MilestoneReward> byKey(String key) {
    return Optional.ofNullable(BY_KEY.get(key));
  }

  /**
   * Returns all skill-tier milestones strictly above {@code fromLevel} and at most {@code toLevel},
   * ordered by ascending threshold.
   */
  public static List<MilestoneReward> crossedSkill(Skill skill, int fromLevel, int toLevel) {
    if (toLevel <= fromLevel) {
      return List.of();
    }
    var entries = BY_SKILL.getOrDefault(skill, List.of());
    var crossed = new ArrayList<MilestoneReward>();
    for (var entry : entries) {
      if (entry.level() > fromLevel && entry.level() <= toLevel) {
        crossed.add(entry.reward());
      }
    }
    return List.copyOf(crossed);
  }

  /**
   * Returns all power-level milestones strictly above {@code fromPower} and at most {@code
   * toPower}, ordered by ascending threshold.
   */
  public static List<MilestoneReward> crossedPower(int fromPower, int toPower) {
    if (toPower <= fromPower) {
      return List.of();
    }
    var crossed = new ArrayList<MilestoneReward>();
    for (var entry : POWER_ENTRIES) {
      if (entry.powerLevel() > fromPower && entry.powerLevel() <= toPower) {
        crossed.add(entry.reward());
      }
    }
    return List.copyOf(crossed);
  }

  private static void register(
      List<MilestoneReward> all, Map<String, MilestoneReward> byKey, MilestoneReward reward) {
    if (byKey.put(reward.key(), reward) != null) {
      throw new IllegalStateException("duplicate milestone key: " + reward.key());
    }
    all.add(reward);
  }

  private static List<SkillEntry> buildSkillEntries(Skill skill) {
    String themeItem = themedMaterial(skill);
    return List.of(
        skillEntry(
            skill,
            50,
            CelebrationTier.PERSONAL,
            new RewardPayout(0L, List.of(RewardItem.material(themeItem, 8)))),
        skillEntry(
            skill,
            100,
            CelebrationTier.PERSONAL,
            new RewardPayout(0L, List.of(RewardItem.material("experience_bottle", 8)))),
        skillEntry(
            skill,
            250,
            CelebrationTier.SERVER,
            new RewardPayout(10L, List.of(RewardItem.discoveryBook()))),
        skillEntry(
            skill,
            500,
            CelebrationTier.SERVER,
            new RewardPayout(
                20L,
                List.of(RewardItem.stormShards(1), RewardItem.material("experience_bottle", 12)))),
        skillEntry(
            skill,
            750,
            CelebrationTier.SERVER,
            new RewardPayout(40L, List.of(RewardItem.stormShards(1), RewardItem.spellScrolls(1)))),
        skillEntry(
            skill,
            1000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(75L, List.of(RewardItem.stormShards(2), RewardItem.spellScrolls(2)))));
  }

  private static SkillEntry skillEntry(
      Skill skill, int level, CelebrationTier tier, RewardPayout payout) {
    var skillTier = SkillTier.forLevel(level);
    String key = "skill:" + skill.id() + ":lv" + level;
    String title = SkillsCopy.milestoneSkillTitle(skillTier.displayName(), skill.titleNoun());
    return new SkillEntry(level, new MilestoneReward(key, title, tier, payout));
  }

  private static List<PowerEntry> buildPowerEntries() {
    return List.of(
        powerEntry(
            500,
            CelebrationTier.PERSONAL,
            new RewardPayout(10L, List.of(RewardItem.material("experience_bottle", 4)))),
        powerEntry(
            1000,
            CelebrationTier.SERVER,
            new RewardPayout(
                20L,
                List.of(RewardItem.material("experience_bottle", 8), RewardItem.discoveryBook()))),
        powerEntry(
            2500,
            CelebrationTier.SERVER,
            new RewardPayout(
                40L,
                List.of(RewardItem.stormShards(1), RewardItem.material("experience_bottle", 12)))),
        powerEntry(
            5000,
            CelebrationTier.SERVER,
            new RewardPayout(
                75L,
                List.of(RewardItem.stormShards(1), RewardItem.material("experience_bottle", 16)))),
        powerEntry(
            10000,
            CelebrationTier.SERVER,
            new RewardPayout(
                125L,
                List.of(RewardItem.stormShards(2), RewardItem.material("experience_bottle", 24)))),
        powerEntry(
            15000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(
                175L,
                List.of(RewardItem.stormShards(3), RewardItem.material("experience_bottle", 32)))),
        powerEntry(
            20000,
            CelebrationTier.GRANDMASTER,
            new RewardPayout(
                250L,
                List.of(RewardItem.stormShards(4), RewardItem.material("experience_bottle", 48)))));
  }

  private static PowerEntry powerEntry(int powerLevel, CelebrationTier tier, RewardPayout payout) {
    String key = "power:" + powerLevel;
    String title = SkillsCopy.milestonePowerTitle(powerLevel);
    return new PowerEntry(powerLevel, new MilestoneReward(key, title, tier, payout));
  }

  private static String themedMaterial(Skill skill) {
    return THEMED_MATERIALS.getOrDefault(skill, "emerald");
  }
}
