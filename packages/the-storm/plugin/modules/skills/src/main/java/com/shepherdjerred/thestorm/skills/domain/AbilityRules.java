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
    registerGathering(list);
    registerCombat(list);
    registerCraftUtility(list);
    registerAdventureArcane(list);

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

  private static void add(List<ActiveAbility> list, Skill skill, int unlockLevel, PerkMeta meta) {
    list.add(new ActiveAbility(skill, unlockLevel, meta));
  }

  private static void registerGathering(List<ActiveAbility> list) {
    add(
        list,
        Skill.MINING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "super_breaker",
            "Super Breaker",
            "Surge of Haste and boosted double-drop chance while mining."));
    add(
        list,
        Skill.MINING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "vein_pulse",
            "Vein Pulse",
            "Breaks connected ore blocks in the same vein with one swing."));
    add(
        list,
        Skill.MINING,
        TIER_3_UNLOCK,
        new PerkMeta(
            "blast_quarry", "Blast Quarry", "Clears a 3x3 mining face with protected ore drops."));

    add(
        list,
        Skill.WOODCUTTING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "tree_feller", "Tree Feller", "Fells an entire natural tree trunk in a single burst."));
    add(
        list,
        Skill.WOODCUTTING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "timber_rush",
            "Timber Rush",
            "Grants rapid Haste and bonus log drops while chopping."));
    add(
        list,
        Skill.WOODCUTTING,
        TIER_3_UNLOCK,
        new PerkMeta(
            "forest_bounty",
            "Forest Bounty",
            "Doubles wood, sapling, and apple yields and auto-replants."));

    add(
        list,
        Skill.EXCAVATION,
        TIER_1_UNLOCK,
        new PerkMeta(
            "giga_drill",
            "Giga Drill Breaker",
            "Massive Haste and boosted treasure discovery while digging."));
    add(
        list,
        Skill.EXCAVATION,
        TIER_2_UNLOCK,
        new PerkMeta(
            "earth_sieve", "Earth Sieve", "Dramatically raises material and book treasure rolls."));
    add(
        list,
        Skill.EXCAVATION,
        TIER_3_UNLOCK,
        new PerkMeta(
            "archaeology_surge",
            "Archaeology Surge",
            "Boosts rare scroll and Storm Shard excavation tables."));

    add(
        list,
        Skill.HERBALISM,
        TIER_1_UNLOCK,
        new PerkMeta(
            "green_terra", "Green Terra", "Triples crop drop chance and enriches nearby soil."));
    add(
        list,
        Skill.HERBALISM,
        TIER_2_UNLOCK,
        new PerkMeta(
            "verdant_bloom", "Verdant Bloom", "Pulses growth across nearby crops and saplings."));
    add(
        list,
        Skill.HERBALISM,
        TIER_3_UNLOCK,
        new PerkMeta(
            "harvest_scythe",
            "Harvest Scythe",
            "Reaps and replants mature crops in a wide radius."));

    add(
        list,
        Skill.FISHING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "masters_cast",
            "Master's Cast",
            "Accelerates bite speed and boosts fishing treasure odds."));
    add(
        list,
        Skill.FISHING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "deep_trawl", "Deep Trawl", "Grants chance for double catches and bonus ocean loot."));
    add(
        list,
        Skill.FISHING,
        TIER_3_UNLOCK,
        new PerkMeta(
            "storm_lure",
            "Storm Lure",
            "Attracts rare scrolls, enchanted books, and Storm Shards."));
  }

  private static void registerCombat(List<ActiveAbility> list) {
    add(
        list,
        Skill.SWORDS,
        TIER_1_UNLOCK,
        new PerkMeta(
            "serrated_strikes",
            "Serrated Strikes",
            "Sword hits cleave nearby foes and apply guaranteed bleed."));
    add(
        list,
        Skill.SWORDS,
        TIER_2_UNLOCK,
        new PerkMeta(
            "whirlwind",
            "Whirlwind",
            "Spinning slash damages and knocks back surrounding enemies."));
    add(
        list,
        Skill.SWORDS,
        TIER_3_UNLOCK,
        new PerkMeta(
            "duelists_focus",
            "Duelist's Focus",
            "Empowers single-target strikes with heightened crit and counter."));

    add(
        list,
        Skill.AXES,
        TIER_1_UNLOCK,
        new PerkMeta(
            "skull_splitter",
            "Skull Splitter",
            "Axe swings deal splash damage around the struck target."));
    add(
        list,
        Skill.AXES,
        TIER_2_UNLOCK,
        new PerkMeta(
            "berserk_cleave", "Berserk Cleave", "Boosts critical chance and heavy armor impact."));
    add(
        list,
        Skill.AXES,
        TIER_3_UNLOCK,
        new PerkMeta(
            "titan_slam",
            "Titan Slam",
            "Crushing overhead blow that staggers and sunders nearby foes."));

    add(
        list,
        Skill.ARCHERY,
        TIER_1_UNLOCK,
        new PerkMeta(
            "focus_shot", "Focus Shot", "Empowers arrows with higher velocity and bonus damage."));
    add(
        list,
        Skill.ARCHERY,
        TIER_2_UNLOCK,
        new PerkMeta("volley", "Volley", "Looses a rapid spread of bonus arrows on full draw."));
    add(
        list,
        Skill.ARCHERY,
        TIER_3_UNLOCK,
        new PerkMeta(
            "hunters_mark",
            "Hunter's Mark",
            "Marks struck targets to take amplified ranged damage."));

    add(
        list,
        Skill.UNARMED,
        TIER_1_UNLOCK,
        new PerkMeta(
            "berserk", "Berserk", "Boosts bare-handed damage and instantly breaks soft blocks."));
    add(
        list,
        Skill.UNARMED,
        TIER_2_UNLOCK,
        new PerkMeta(
            "iron_palm", "Iron Palm", "Heavy palm strikes launch foes back with shockwave force."));
    add(
        list,
        Skill.UNARMED,
        TIER_3_UNLOCK,
        new PerkMeta(
            "wind_fist", "Wind Fist", "Rapid flurry granting Haste, Speed, and arrow deflection."));

    add(
        list,
        Skill.TAMING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "call_of_the_wild",
            "Call of the Wild",
            "Rallies nearby tamed companions with Speed and Strength."));
    add(
        list,
        Skill.TAMING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "pack_frenzy",
            "Pack Frenzy",
            "Companions attack faster and inflict guaranteed Gore bleed."));
    add(
        list,
        Skill.TAMING,
        TIER_3_UNLOCK,
        new PerkMeta(
            "guardian_howl",
            "Guardian Howl",
            "Shields tamed companions with Resistance and Regeneration."));
  }

  private static void registerCraftUtility(List<ActiveAbility> list) {
    add(
        list,
        Skill.REPAIR,
        TIER_1_UNLOCK,
        new PerkMeta(
            "field_mend",
            "Field Mend",
            "Boosts durability restored and Arcane Forging chance on repair."));
    add(
        list,
        Skill.REPAIR,
        TIER_2_UNLOCK,
        new PerkMeta(
            "master_temper",
            "Master Temper",
            "Grants temporary unbreaking protection to repaired gear."));

    add(
        list,
        Skill.ALCHEMY,
        TIER_1_UNLOCK,
        new PerkMeta(
            "alchemists_surge",
            "Alchemist's Surge",
            "Supercharges nearby brewing stand speed and bonus yield."));
    add(
        list,
        Skill.ALCHEMY,
        TIER_2_UNLOCK,
        new PerkMeta(
            "elixir_infusion",
            "Elixir Infusion",
            "Extends duration and potency of potions brewed during the surge."));

    add(
        list,
        Skill.SMELTING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "kiln_overdrive",
            "Kiln Overdrive",
            "Accelerates furnace smelting speed and fuel efficiency."));
    add(
        list,
        Skill.SMELTING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "molten_fortune",
            "Molten Fortune",
            "Significantly boosts Second Smelt and bonus nugget rolls."));

    add(
        list,
        Skill.SALVAGE,
        TIER_1_UNLOCK,
        new PerkMeta(
            "precision_strip",
            "Precision Strip",
            "Boosts Arcane Salvage enchanted book extraction chance."));
    add(
        list,
        Skill.SALVAGE,
        TIER_2_UNLOCK,
        new PerkMeta(
            "scrappers_rush",
            "Scrapper's Rush",
            "Maximizes material recovery ratio from salvaged items."));

    add(
        list,
        Skill.COOKING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "chefs_rush", "Chef's Rush", "Speeds up smokers and boosts double-serving chances."));
    add(
        list,
        Skill.COOKING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "grand_feast",
            "Grand Feast",
            "Nourishes nearby allies with bonus saturation and brief Regen."));
  }

  private static void registerAdventureArcane(List<ActiveAbility> list) {
    add(
        list,
        Skill.ACROBATICS,
        TIER_1_UNLOCK,
        new PerkMeta(
            "wind_dash", "Wind Dash", "Burst of forward momentum with boosted dodge chance."));
    add(
        list,
        Skill.ACROBATICS,
        TIER_2_UNLOCK,
        new PerkMeta(
            "cloud_step",
            "Cloud Step",
            "Grants Slow Falling and Jump Boost for agile aerial movement."));

    add(
        list,
        Skill.ARCANA,
        TIER_1_UNLOCK,
        new PerkMeta(
            "arcane_echo", "Arcane Echo", "Amplifies spell scroll effects and XP attunement."));
    add(
        list,
        Skill.ARCANA,
        TIER_2_UNLOCK,
        new PerkMeta(
            "enchanters_insight",
            "Enchanter's Insight",
            "Raises lapis refund, level refund, and overcharge chances."));

    add(
        list,
        Skill.EXPLORATION,
        TIER_1_UNLOCK,
        new PerkMeta(
            "pathfinders_stride",
            "Pathfinder's Stride",
            "Grants Speed and reduced hunger drain across open terrain."));
    add(
        list,
        Skill.EXPLORATION,
        TIER_2_UNLOCK,
        new PerkMeta(
            "treasure_sense",
            "Treasure Sense",
            "Boosts chest Luck and highlights nearby unopened containers."));

    add(
        list,
        Skill.SEAFARING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "tidal_surge",
            "Tidal Surge",
            "Grants Dolphin's Grace and accelerated boat propulsion."));
    add(
        list,
        Skill.SEAFARING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "abyssal_breath",
            "Abyssal Breath",
            "Grants Water Breathing and underwater Night Vision."));

    add(
        list,
        Skill.TRADING,
        TIER_1_UNLOCK,
        new PerkMeta(
            "merchant_charm",
            "Merchant's Charm",
            "Temporarily boosts villager trade discounts and barter luck."));
    add(
        list,
        Skill.TRADING,
        TIER_2_UNLOCK,
        new PerkMeta(
            "gilded_bargain",
            "Gilded Bargain",
            "Grants bonus emerald rebates and extra items on trades."));
  }
}
