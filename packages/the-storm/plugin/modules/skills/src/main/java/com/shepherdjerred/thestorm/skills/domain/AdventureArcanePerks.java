package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.mult;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusPct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusVal;

/** Perk definitions for the five Adventure and Arcane skills. */
final class AdventureArcanePerks {

  private AdventureArcanePerks() {}

  static void register(PerkRegistrar reg) {
    registerAcrobatics(reg);
    registerArcana(reg);
    registerExploration(reg);
    registerSeafaring(reg);
    registerTrading(reg);
  }

  private static void registerAcrobatics(PerkRegistrar reg) {
    var s = Skill.ACROBATICS;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "acrobatics_roll", "Graceful Roll", "Chance to roll on landing, reducing fall damage."),
        lv ->
            String.format(
                "%s, %s fall dmg",
                pct(SkillPerks.rollChance(lv), "roll"),
                pct(1.0 - SkillPerks.fallDamageMultiplier(lv), "less")));
    reg.constant(
        s,
        100,
        new PerkMeta("acrobatics_dodge", "Dodge", "Chance to halve incoming combat damage."),
        lv -> pct(SkillPerks.dodgeChance(lv), "dodge chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "acrobatics_feather_step",
            "Feather Step",
            "Reduces sprint hunger exhaustion while moving."),
        lv -> pct(lv / 4000.0, "less sprint drain"));
    reg.spec1(
        s,
        new PerkMeta(
            "acrobatics_spec1_tumbler",
            "Tumbler",
            "Boosts graceful roll chance and fall mitigation."),
        lv -> plusPct(0.10 + lv / 8000.0, "roll chance"));
    reg.spec1(
        s,
        new PerkMeta("acrobatics_spec1_evader", "Evader", "Increases combat dodge probability."),
        lv -> plusPct(0.05 + lv / 10_000.0, "dodge chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "acrobatics_spec1_sprinter",
            "Sprinter",
            "Grants higher sprint efficiency and brief step speed."),
        lv -> plusPct(0.10 + lv / 8000.0, "sprint efficiency"));
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_shadow_step",
            "Shadow Step",
            "Dodging an attack grants a brief Speed II burst."),
        lv -> String.format("Speed II (%ds)", 2 + lv / 400));
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_cat_fall",
            "Cat Fall",
            "A successful graceful roll prevents lethal fall damage."),
        lv -> "Survives lethal falls on roll");
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_windrunner",
            "Windrunner",
            "Grants Jump Boost I while Wind Dash or Cloud Step is active."),
        lv -> "Jump Boost I on active");
  }

  private static void registerArcana(PerkRegistrar reg) {
    var s = Skill.ARCANA;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "arcana_xp_attunement",
            "XP Attunement",
            "Increases experience gained from enchanting and disenchanting."),
        lv -> plusPct(lv / 4000.0, "arcane XP"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "arcana_lapis_saver",
            "Lapis Saver",
            "Chance to refund lapis lazuli used at an enchanting table."),
        lv -> pct(lv / 2500.0, "lapis refund chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "arcana_scroll_resonance",
            "Scroll Resonance",
            "Enhances spell scroll potency and cooldown recovery."),
        lv -> plusPct(lv / 5000.0, "scroll potency"));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_enchanter",
            "Enchanter",
            "Chance to refund 1 experience level after enchanting."),
        lv -> pct(0.10 + lv / 6000.0, "level refund chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_scribe", "Scribe", "Boosts spell scroll effectiveness and duration."),
        lv -> plusPct(0.12 + lv / 6000.0, "scroll power"));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_channeler",
            "Channeler",
            "Increases XP orb drops from grindstones and enchanting."),
        lv -> plusPct(0.15 + lv / 5000.0, "orb bonus"));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_overcharge",
            "Overcharge",
            "Chance for a freshly applied enchantment to gain +1 level."),
        lv -> pct(0.05 + lv / 12_500.0, "overcharge chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_leyline",
            "Leyline Conduit",
            "Reduces active ability cooldowns across all skills."),
        lv -> pct(0.08 + lv / 10_000.0, "cooldown reduction"));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_archmage",
            "Archmage",
            "Chance to cast a spell scroll without consuming it."),
        lv -> pct(0.08 + lv / 8000.0, "scroll preserve chance"));
  }

  private static void registerExploration(PerkRegistrar reg) {
    var s = Skill.EXPLORATION;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "exploration_trailblazer",
            "Trailblazer",
            "Awards bonus XP when charting new biomes and structures."),
        lv -> plusPct(lv / 4000.0, "discovery XP"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "exploration_loot_luck",
            "Wayfarer's Luck",
            "Adds passive Luck when opening unexplored loot chests."),
        lv -> plusVal(SkillPerks.explorationLuckBonus(lv), "Luck"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "exploration_cartographer",
            "Cartographer",
            "Reveals nearby unopened chests during Treasure Sense."),
        lv -> String.format("%dm sense radius", 12 + lv / 100));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_scout",
            "Scout",
            "Increases overland movement speed on paths and grass."),
        lv -> plusPct(0.04 + lv / 12_500.0, "travel speed"));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_delver",
            "Delver",
            "Further increases Luck in dungeons, ruins, and vaults."),
        lv -> plusVal(0.5 + SkillPerks.explorationLuckBonus(lv) * 0.5, "dungeon Luck"));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_nomad",
            "Nomad",
            "Reduces hunger drain while exploring far from home."),
        lv -> pct(0.12 + lv / 6000.0, "less travel hunger"));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_relic_hunter",
            "Relic Hunter",
            "Raises Storm Shard and rare loot chances in chests."),
        lv -> plusPct(0.15 + lv / 5000.0, "rare chest weight"));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_waystone",
            "Waystone Sense",
            "Grants a burst of regeneration upon discovering a new structure."),
        lv -> String.format("Regen I (%ds)", 5 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_horizon",
            "Horizon Stride",
            "Grants brief Night Vision when activating Exploration abilities."),
        lv -> String.format("Night Vision (%ds)", 15 + lv / 50));
  }

  private static void registerSeafaring(PerkRegistrar reg) {
    var s = Skill.SEAFARING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "seafaring_lung_capacity",
            "Deep Breath",
            "Extends underwater air supply while diving."),
        lv -> mult(SkillPerks.seafaringBreathMultiplier(lv), "air supply"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "seafaring_current_rider",
            "Current Rider",
            "Increases swimming and boat travel speed."),
        lv -> mult(SkillPerks.seafaringSpeedMultiplier(lv), "water speed"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "seafaring_ocean_grace", "Ocean's Grace", "Reduces underwater mining penalty."),
        lv -> plusPct(lv / 4000.0, "underwater mining"));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_helmsman", "Helmsman", "Further boosts boat speed across open water."),
        lv -> plusPct(0.08 + lv / 8000.0, "boat speed"));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_diver",
            "Pearl Diver",
            "Boosts underwater air and sea-floor gathering drops."),
        lv -> plusPct(0.15 + lv / 5000.0, "dive air & drops"));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_corsair",
            "Corsair",
            "Deals bonus damage against drowned, guardians, and aquatic mobs."),
        lv -> plusPct(0.10 + lv / 8000.0, "aquatic damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_abyssal",
            "Abyssal Sight",
            "Grants underwater Night Vision and Dolphin's Grace bursts."),
        lv -> "Underwater Night Vision");
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_tempest_sail",
            "Tempest Sail",
            "Accelerates water speed further during rain and thunderstorms."),
        lv -> plusPct(0.12 + lv / 6000.0, "storm water speed"));
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_tidecaller",
            "Tidecaller",
            "Amplifies trident damage and riptide propulsion."),
        lv -> plusPct(0.12 + lv / 6000.0, "trident power"));
  }

  private static void registerTrading(PerkRegistrar reg) {
    var s = Skill.TRADING;
    reg.constant(
        s,
        25,
        new PerkMeta("trading_haggler", "Haggler", "Reduces emerald costs on villager trades."),
        lv -> pct(SkillPerks.tradingDiscountFraction(lv), "emerald discount"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "trading_barter_bonus",
            "Barter Bonus",
            "Chance to receive an extra item from villager trades and piglin barters."),
        lv -> pct(SkillPerks.tradingBarterBonusChance(lv), "bonus item chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "trading_guild_favor",
            "Guild Favor",
            "Increases XP earned from trading and hero-of-the-village synergy."),
        lv -> plusPct(lv / 4000.0, "trading XP"));
    reg.spec1(
        s,
        new PerkMeta("trading_spec1_broker", "Broker", "Deepens villager emerald discounts."),
        lv -> plusPct(0.05 + lv / 10_000.0, "extra discount"));
    reg.spec1(
        s,
        new PerkMeta(
            "trading_spec1_appraiser",
            "Appraiser",
            "Boosts trading XP and wandering trader bonus offers."),
        lv -> plusPct(0.15 + lv / 5000.0, "trade XP"));
    reg.spec1(
        s,
        new PerkMeta(
            "trading_spec1_caravan",
            "Caravaner",
            "Increases chance for bonus items on trade completion."),
        lv -> plusPct(0.08 + lv / 8000.0, "bonus item chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_magnate",
            "Magnate",
            "Grants deeper discounts on Master-level villager trades."),
        lv -> plusPct(0.10 + lv / 8000.0, "master trade discount"));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_golden_touch",
            "Golden Touch",
            "Chance to receive an emerald rebate on completed trades."),
        lv -> pct(0.10 + lv / 8000.0, "emerald rebate chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_patron",
            "Patron",
            "Boosts villager reputation gain and restock responsiveness."),
        lv -> plusPct(0.20 + lv / 4000.0, "reputation gain"));
  }
}
