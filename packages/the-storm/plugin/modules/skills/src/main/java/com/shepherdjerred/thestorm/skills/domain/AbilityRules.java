package com.shepherdjerred.thestorm.skills.domain;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Active ability catalog and duration, cooldown, and loadout resolution rules. */
public final class AbilityRules {

  public static final int TIER_1_UNLOCK = 50;
  public static final int TIER_2_UNLOCK = 250;
  public static final int TIER_3_UNLOCK = 600;

  public static final int MIN_DURATION_SECONDS = 4;
  public static final int MAX_DURATION_SECONDS = 20;
  public static final int MAX_COOLDOWN_SECONDS = 180;
  public static final int MIN_COOLDOWN_SECONDS = 90;

  private static final List<ActiveAbility> ALL;
  private static final Map<Skill, List<ActiveAbility>> BY_SKILL;
  private static final Map<String, ActiveAbility> BY_ID;

  static {
    var list = new ArrayList<ActiveAbility>();
    var reg = new Registrar(list);
    registerGathering(reg);
    registerCombat(reg);
    registerCraftUtility(reg);
    registerAdventureArcane(reg);

    var bySkillMutable = new EnumMap<Skill, List<ActiveAbility>>(Skill.class);
    var byIdMutable = new LinkedHashMap<String, ActiveAbility>(list.size());
    for (var ability : list) {
      if (byIdMutable.put(ability.id(), ability) != null) {
        throw new IllegalStateException("duplicate active ability id: " + ability.id());
      }
      bySkillMutable.computeIfAbsent(ability.skill(), ignored -> new ArrayList<>()).add(ability);
    }

    var immutableBySkill = new EnumMap<Skill, List<ActiveAbility>>(Skill.class);
    for (var skill : Skill.values()) {
      immutableBySkill.put(skill, List.copyOf(bySkillMutable.getOrDefault(skill, List.of())));
    }

    ALL = List.copyOf(list);
    BY_SKILL = Map.copyOf(immutableBySkill);
    BY_ID = Map.copyOf(byIdMutable);
  }

  private AbilityRules() {}

  /** All registered active abilities across every skill. */
  public static List<ActiveAbility> all() {
    return ALL;
  }

  /** Ordered active abilities for {@code skill} (ascending by unlock level). */
  public static List<ActiveAbility> forSkill(Skill skill) {
    return BY_SKILL.getOrDefault(skill, List.of());
  }

  /** Looks up an active ability by its stable ID. */
  public static Optional<ActiveAbility> byId(String abilityId) {
    return Optional.ofNullable(BY_ID.get(abilityId));
  }

  /** Default tier-1 (Lv 50) active ability for {@code skill}. */
  public static ActiveAbility defaultFor(Skill skill) {
    return forSkill(skill).getFirst();
  }

  /** Active ability duration in seconds, scaling linearly from 4s (Lv 0) to 20s (Lv 1000). */
  public static int durationSeconds(int level) {
    SkillPerks.valid(level);
    return MIN_DURATION_SECONDS
        + (level * (MAX_DURATION_SECONDS - MIN_DURATION_SECONDS)) / Experience.MAX_LEVEL;
  }

  /** Shared per-skill cooldown in seconds, scaling linearly from 180s (Lv 0) to 90s (Lv 1000). */
  public static int cooldownSeconds(int level) {
    SkillPerks.valid(level);
    return MAX_COOLDOWN_SECONDS
        - (level * (MAX_COOLDOWN_SECONDS - MIN_COOLDOWN_SECONDS)) / Experience.MAX_LEVEL;
  }

  /**
   * Resolves the active ability usable by a player at {@code level} with {@code loadout}: returns
   * the equipped active if it belongs to {@code skill} and is unlocked, otherwise falls back to the
   * default Lv 50 active if unlocked, otherwise empty.
   */
  public static Optional<ActiveAbility> effectiveActive(
      Skill skill, int level, SkillLoadout loadout) {
    SkillPerks.valid(level);
    var equippedId = loadout.equippedActive();
    if (equippedId != null) {
      var equipped = BY_ID.get(equippedId);
      if (equipped != null && equipped.skill() == skill && level >= equipped.unlockLevel()) {
        return Optional.of(equipped);
      }
    }
    var fallback = defaultFor(skill);
    if (level >= fallback.unlockLevel()) {
      return Optional.of(fallback);
    }
    return Optional.empty();
  }

  private record Registrar(List<ActiveAbility> list) {
    void tier1(Skill skill, String id, String name, String description) {
      list.add(new ActiveAbility(skill, TIER_1_UNLOCK, new PerkMeta(id, name, description)));
    }

    void tier2(Skill skill, String id, String name, String description) {
      list.add(new ActiveAbility(skill, TIER_2_UNLOCK, new PerkMeta(id, name, description)));
    }

    void tier3(Skill skill, String id, String name, String description) {
      list.add(new ActiveAbility(skill, TIER_3_UNLOCK, new PerkMeta(id, name, description)));
    }
  }

  private static void registerGathering(Registrar reg) {
    reg.tier1(
        Skill.MINING,
        "super_breaker",
        SkillsCopy.abilitySuperBreakerName(),
        SkillsCopy.abilitySuperBreakerDescription());
    reg.tier2(
        Skill.MINING,
        "vein_pulse",
        SkillsCopy.abilityVeinPulseName(),
        SkillsCopy.abilityVeinPulseDescription());
    reg.tier3(
        Skill.MINING,
        "blast_quarry",
        SkillsCopy.abilityBlastQuarryName(),
        SkillsCopy.abilityBlastQuarryDescription());

    reg.tier1(
        Skill.WOODCUTTING,
        "tree_feller",
        SkillsCopy.abilityTreeFellerName(),
        SkillsCopy.abilityTreeFellerDescription());
    reg.tier2(
        Skill.WOODCUTTING,
        "timber_rush",
        SkillsCopy.abilityTimberRushName(),
        SkillsCopy.abilityTimberRushDescription());
    reg.tier3(
        Skill.WOODCUTTING,
        "forest_bounty",
        SkillsCopy.abilityForestBountyName(),
        SkillsCopy.abilityForestBountyDescription());

    reg.tier1(
        Skill.EXCAVATION,
        "giga_drill",
        SkillsCopy.abilityGigaDrillName(),
        SkillsCopy.abilityGigaDrillDescription());
    reg.tier2(
        Skill.EXCAVATION,
        "earth_sieve",
        SkillsCopy.abilityEarthSieveName(),
        SkillsCopy.abilityEarthSieveDescription());
    reg.tier3(
        Skill.EXCAVATION,
        "archaeology_surge",
        SkillsCopy.abilityArchaeologySurgeName(),
        SkillsCopy.abilityArchaeologySurgeDescription());

    reg.tier1(
        Skill.HERBALISM,
        "green_terra",
        SkillsCopy.abilityGreenTerraName(),
        SkillsCopy.abilityGreenTerraDescription());
    reg.tier2(
        Skill.HERBALISM,
        "verdant_bloom",
        SkillsCopy.abilityVerdantBloomName(),
        SkillsCopy.abilityVerdantBloomDescription());
    reg.tier3(
        Skill.HERBALISM,
        "harvest_scythe",
        SkillsCopy.abilityHarvestScytheName(),
        SkillsCopy.abilityHarvestScytheDescription());

    reg.tier1(
        Skill.FISHING,
        "masters_cast",
        SkillsCopy.abilityMastersCastName(),
        SkillsCopy.abilityMastersCastDescription());
    reg.tier2(
        Skill.FISHING,
        "deep_trawl",
        SkillsCopy.abilityDeepTrawlName(),
        SkillsCopy.abilityDeepTrawlDescription());
    reg.tier3(
        Skill.FISHING,
        "storm_lure",
        SkillsCopy.abilityStormLureName(),
        SkillsCopy.abilityStormLureDescription());
  }

  private static void registerCombat(Registrar reg) {
    reg.tier1(
        Skill.SWORDS,
        "serrated_strikes",
        SkillsCopy.abilitySerratedStrikesName(),
        SkillsCopy.abilitySerratedStrikesDescription());
    reg.tier2(
        Skill.SWORDS,
        "whirlwind",
        SkillsCopy.abilityWhirlwindName(),
        SkillsCopy.abilityWhirlwindDescription());
    reg.tier3(
        Skill.SWORDS,
        "duelists_focus",
        SkillsCopy.abilityDuelistsFocusName(),
        SkillsCopy.abilityDuelistsFocusDescription());

    reg.tier1(
        Skill.AXES,
        "skull_splitter",
        SkillsCopy.abilitySkullSplitterName(),
        SkillsCopy.abilitySkullSplitterDescription());
    reg.tier2(
        Skill.AXES,
        "berserk_cleave",
        SkillsCopy.abilityBerserkCleaveName(),
        SkillsCopy.abilityBerserkCleaveDescription());
    reg.tier3(
        Skill.AXES,
        "titan_slam",
        SkillsCopy.abilityTitanSlamName(),
        SkillsCopy.abilityTitanSlamDescription());

    reg.tier1(
        Skill.ARCHERY,
        "focus_shot",
        SkillsCopy.abilityFocusShotName(),
        SkillsCopy.abilityFocusShotDescription());
    reg.tier2(
        Skill.ARCHERY,
        "volley",
        SkillsCopy.abilityVolleyName(),
        SkillsCopy.abilityVolleyDescription());
    reg.tier3(
        Skill.ARCHERY,
        "hunters_mark",
        SkillsCopy.abilityHuntersMarkName(),
        SkillsCopy.abilityHuntersMarkDescription());

    reg.tier1(
        Skill.UNARMED,
        "berserk",
        SkillsCopy.abilityBerserkName(),
        SkillsCopy.abilityBerserkDescription());
    reg.tier2(
        Skill.UNARMED,
        "iron_palm",
        SkillsCopy.abilityIronPalmName(),
        SkillsCopy.abilityIronPalmDescription());
    reg.tier3(
        Skill.UNARMED,
        "wind_fist",
        SkillsCopy.abilityWindFistName(),
        SkillsCopy.abilityWindFistDescription());

    reg.tier1(
        Skill.TAMING,
        "call_of_the_wild",
        SkillsCopy.abilityCallOfTheWildName(),
        SkillsCopy.abilityCallOfTheWildDescription());
    reg.tier2(
        Skill.TAMING,
        "pack_frenzy",
        SkillsCopy.abilityPackFrenzyName(),
        SkillsCopy.abilityPackFrenzyDescription());
    reg.tier3(
        Skill.TAMING,
        "guardian_howl",
        SkillsCopy.abilityGuardianHowlName(),
        SkillsCopy.abilityGuardianHowlDescription());
  }

  private static void registerCraftUtility(Registrar reg) {
    reg.tier1(
        Skill.REPAIR,
        "field_mend",
        SkillsCopy.abilityFieldMendName(),
        SkillsCopy.abilityFieldMendDescription());
    reg.tier2(
        Skill.REPAIR,
        "master_temper",
        SkillsCopy.abilityMasterTemperName(),
        SkillsCopy.abilityMasterTemperDescription());

    reg.tier1(
        Skill.ALCHEMY,
        "alchemists_surge",
        SkillsCopy.abilityAlchemistsSurgeName(),
        SkillsCopy.abilityAlchemistsSurgeDescription());
    reg.tier2(
        Skill.ALCHEMY,
        "elixir_infusion",
        SkillsCopy.abilityElixirInfusionName(),
        SkillsCopy.abilityElixirInfusionDescription());

    reg.tier1(
        Skill.SMELTING,
        "kiln_overdrive",
        SkillsCopy.abilityKilnOverdriveName(),
        SkillsCopy.abilityKilnOverdriveDescription());
    reg.tier2(
        Skill.SMELTING,
        "molten_fortune",
        SkillsCopy.abilityMoltenFortuneName(),
        SkillsCopy.abilityMoltenFortuneDescription());

    reg.tier1(
        Skill.SALVAGE,
        "precision_strip",
        SkillsCopy.abilityPrecisionStripName(),
        SkillsCopy.abilityPrecisionStripDescription());
    reg.tier2(
        Skill.SALVAGE,
        "scrappers_rush",
        SkillsCopy.abilityScrappersRushName(),
        SkillsCopy.abilityScrappersRushDescription());

    reg.tier1(
        Skill.COOKING,
        "chefs_rush",
        SkillsCopy.abilityChefsRushName(),
        SkillsCopy.abilityChefsRushDescription());
    reg.tier2(
        Skill.COOKING,
        "grand_feast",
        SkillsCopy.abilityGrandFeastName(),
        SkillsCopy.abilityGrandFeastDescription());
  }

  private static void registerAdventureArcane(Registrar reg) {
    reg.tier1(
        Skill.ACROBATICS,
        "wind_dash",
        SkillsCopy.abilityWindDashName(),
        SkillsCopy.abilityWindDashDescription());
    reg.tier2(
        Skill.ACROBATICS,
        "cloud_step",
        SkillsCopy.abilityCloudStepName(),
        SkillsCopy.abilityCloudStepDescription());

    reg.tier1(
        Skill.ARCANA,
        "arcane_echo",
        SkillsCopy.abilityArcaneEchoName(),
        SkillsCopy.abilityArcaneEchoDescription());
    reg.tier2(
        Skill.ARCANA,
        "enchanters_insight",
        SkillsCopy.abilityEnchantersInsightName(),
        SkillsCopy.abilityEnchantersInsightDescription());

    reg.tier1(
        Skill.EXPLORATION,
        "pathfinders_stride",
        SkillsCopy.abilityPathfindersStrideName(),
        SkillsCopy.abilityPathfindersStrideDescription());
    reg.tier2(
        Skill.EXPLORATION,
        "treasure_sense",
        SkillsCopy.abilityTreasureSenseName(),
        SkillsCopy.abilityTreasureSenseDescription());

    reg.tier1(
        Skill.SEAFARING,
        "tidal_surge",
        SkillsCopy.abilityTidalSurgeName(),
        SkillsCopy.abilityTidalSurgeDescription());
    reg.tier2(
        Skill.SEAFARING,
        "abyssal_breath",
        SkillsCopy.abilityAbyssalBreathName(),
        SkillsCopy.abilityAbyssalBreathDescription());

    reg.tier1(
        Skill.TRADING,
        "merchant_charm",
        SkillsCopy.abilityMerchantCharmName(),
        SkillsCopy.abilityMerchantCharmDescription());
    reg.tier2(
        Skill.TRADING,
        "gilded_bargain",
        SkillsCopy.abilityGildedBargainName(),
        SkillsCopy.abilityGildedBargainDescription());
  }
}
