package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.mult;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusPct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusVal;

/** Perk definitions for the five Craft and Utility skills. */
final class CraftUtilityPerks {

  private CraftUtilityPerks() {}

  static void register(PerkRegistrar reg) {
    registerRepair(reg);
    registerAlchemy(reg);
    registerSmelting(reg);
    registerSalvage(reg);
    registerCooking(reg);
  }

  private static void registerRepair(PerkRegistrar reg) {
    var s = Skill.REPAIR;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "repair_mastery", "Repair Mastery", "Restores more durability per repair ingredient."),
        lv -> String.format("%d%% base durability", 25 + lv / 40));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "repair_super_repair",
            "Super Repair",
            "Chance to double durability restored on an anvil repair."),
        lv -> pct(lv / 4000.0, "super repair chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "repair_arcane_forging",
            "Arcane Forging",
            "Chance to preserve enchantments when repairing gear."),
        lv -> pct(SkillPerks.arcaneForgingKeepChance(lv), "enchant keep chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_armorsmith", "Armorsmith", "Restores extra durability on armor pieces."),
        lv -> plusPct(0.12 + lv / 6000.0, "armor repair"));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_weaponsmith",
            "Weaponsmith",
            "Restores extra durability on weapons and tools."),
        lv -> plusPct(0.12 + lv / 6000.0, "weapon/tool repair"));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_thrifty",
            "Thrifty Smith",
            "Chance to not consume the repair ingredient."),
        lv -> pct(0.08 + lv / 8000.0, "material save chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_storm_smith",
            "Storm Smith",
            "Unlocks Storm-tier item repair and boosts Arcane Forging."),
        lv -> plusPct(0.15 + lv / 5000.0, "Storm enchant keep"));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_tempering",
            "Master Tempering",
            "Repaired gear resists durability loss for its next uses."),
        lv -> String.format("%d tempered uses", 15 + lv / 25));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_runeforged",
            "Runeforged",
            "Prevents enchantment level downgrades on successful Arcane Forging."),
        lv -> "Zero enchant downgrade");
  }

  private static void registerAlchemy(PerkRegistrar reg) {
    var s = Skill.ALCHEMY;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "alchemy_catalysis", "Catalysis", "Accelerates brewing stands you interact with."),
        lv -> mult(SkillPerks.brewingSpeedMultiplier(lv), "brew speed"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "alchemy_concoctions",
            "Concoctions",
            "Unlocks extended potion recipes and bonus brew XP."),
        lv -> plusPct(lv / 4000.0, "alchemy XP"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "alchemy_potency", "Elixir Potency", "Increases duration of brewed positive potions."),
        lv -> plusPct(lv / 5000.0, "potion duration"));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_brewer", "Swift Brewer", "Further increases brewing stand speed."),
        lv -> plusPct(0.25 + lv / 4000.0, "brew speed"));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_distiller", "Distiller", "Chance to brew an extra potion bottle."),
        lv -> pct(0.08 + lv / 8000.0, "extra bottle chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_herbal_mix",
            "Herbal Alchemist",
            "Extends positive potion durations further."),
        lv -> plusPct(0.15 + lv / 5000.0, "duration"));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_transmuter", "Transmuter", "Chance to refund rare brewing reagents."),
        lv -> pct(0.10 + lv / 8000.0, "reagent save chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_splash_master",
            "Splash Master",
            "Widens splash and lingering potion effective radius."),
        lv -> plusPct(0.20 + lv / 5000.0, "splash radius"));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_philosopher",
            "Philosopher",
            "Chance to upgrade brewed potions to extended potency."),
        lv -> pct(0.08 + lv / 8000.0, "potency upgrade"));
  }

  private static void registerSmelting(PerkRegistrar reg) {
    var s = Skill.SMELTING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "smelting_fuel_efficiency",
            "Fuel Efficiency",
            "Extends fuel burn duration in furnaces you load."),
        lv -> plusPct(lv / 2000.0, "fuel duration"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "smelting_second_smelt",
            "Second Smelt",
            "Chance to yield an extra ingot or refined item."),
        lv -> pct(SkillPerks.doubleSmeltChance(lv), "double smelt chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "smelting_flux_mining",
            "Flux Refining",
            "Chance to auto-smelt raw ores directly when refining."),
        lv -> pct(SkillPerks.autoSmeltChance(lv), "auto-smelt chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_foundry",
            "Foundryman",
            "Boosts Second Smelt double output probability."),
        lv -> plusPct(0.06 + lv / 10_000.0, "double smelt"));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_stoker",
            "Stoker",
            "Significantly extends coal, blaze, and lava fuel burn time."),
        lv -> plusPct(0.20 + lv / 4000.0, "fuel burn time"));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_refiner",
            "Refiner",
            "Grants bonus XP orbs when collecting smelted output."),
        lv -> plusPct(0.20 + lv / 4000.0, "furnace XP"));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_blast_master",
            "Blast Master",
            "Accelerates furnace and blast furnace cook speed."),
        lv -> plusPct(0.25 + lv / 4000.0, "smelt speed"));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_slag_recovery",
            "Slag Recovery",
            "Chance to recover bonus iron or gold nuggets from ore."),
        lv -> pct(0.12 + lv / 6000.0, "bonus nugget chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_volcanic",
            "Volcanic Kiln",
            "Chance for triple output on smelted ingots."),
        lv -> pct(0.05 + lv / 12_500.0, "triple ingot chance"));
  }

  private static void registerSalvage(PerkRegistrar reg) {
    var s = Skill.SALVAGE;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "salvage_advanced",
            "Advanced Salvage",
            "Improves material recovery ratio from damaged tools and armor."),
        lv -> pct(SkillPerks.salvageYieldMultiplier(lv), "yield ratio"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "salvage_arcane",
            "Arcane Salvage",
            "Chance to extract enchantments onto a book when salvaging."),
        lv -> pct(SkillPerks.arcaneSalvageChance(lv), "book extract chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "salvage_storm_craft",
            "Storm Reclamation",
            "Prepares you to reclaim high-tier and Storm-infused gear at Lv 500."),
        lv ->
            lv >= SalvageRules.STORM_SALVAGE_MIN_LEVEL
                ? "Storm salvage unlocked"
                : "Unlocks Lv 500");
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_scrapper",
            "Scrapper",
            "Boosts base material recovery from salvaged gear."),
        lv -> plusPct(0.10 + lv / 8000.0, "material yield"));
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_disenchanter",
            "Disenchanter",
            "Increases Arcane Salvage enchanted book extraction chance."),
        lv -> plusPct(0.10 + lv / 8000.0, "book extract chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_appraiser",
            "Appraiser",
            "Grants bonus nuggets and XP when salvaging gear."),
        lv -> plusPct(0.15 + lv / 5000.0, "salvage XP"));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_storm_reclaim",
            "Storm Reclaimer",
            "Chance to recover a Storm Shard when salvaging Storm-tier items."),
        lv -> pct(0.10 + lv / 8000.0, "Storm Shard chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_perfect_strip",
            "Perfect Strip",
            "Can extract up to two enchantments onto one book."),
        lv -> pct(0.15 + lv / 6000.0, "dual extract chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_forge_cycle",
            "Forge Cycle",
            "Chance to recover full-value ingots even from low-durability gear."),
        lv -> pct(0.10 + lv / 8000.0, "full-yield chance"));
  }

  private static void registerCooking(PerkRegistrar reg) {
    var s = Skill.COOKING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "cooking_hearty_meals",
            "Hearty Meals",
            "Cooked food grants extra saturation when eaten."),
        lv -> plusVal(SkillPerks.cookingSaturationBonus(lv), "saturation"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "cooking_double_servings",
            "Double Servings",
            "Chance to cook an extra portion in smokers and campfires."),
        lv -> pct(SkillPerks.extraDropChance(lv), "extra serving chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "cooking_gourmet", "Gourmet Finish", "Smoker and campfire cooking finishes faster."),
        lv -> plusPct(lv / 4000.0, "cook speed"));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_baker",
            "Baker",
            "Further boosts saturation on bread, pies, and pastries."),
        lv -> plusVal(1.0 + SkillPerks.cookingSaturationBonus(lv) * 0.5, "saturation"));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_roastmaster",
            "Roastmaster",
            "Raises extra serving chance on cooked meats and fish."),
        lv -> plusPct(0.08 + lv / 8000.0, "meat serving chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_provisioner",
            "Provisioner",
            "Chance to refund raw food ingredients when crafting meals."),
        lv -> pct(0.10 + lv / 8000.0, "ingredient save"));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_feast_chef",
            "Feast Chef",
            "Eating a cooked meal shares saturation with nearby allies."),
        lv -> String.format("%dm share radius", 6 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_energizing",
            "Energizing Meal",
            "Eating cooked food grants brief Speed I."),
        lv -> String.format("Speed I (%ds)", 4 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_iron_stomach",
            "Iron Stomach",
            "Clears Hunger and Nausea when eating cooked food."),
        lv -> "Cleanses Hunger & Nausea");
  }
}
