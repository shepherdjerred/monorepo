package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.mult;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.val;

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
            "repair_mastery",
            SkillsCopy.perkRepairMasteryName(),
            SkillsCopy.perkRepairMasteryDescription()),
        lv -> SkillsCopy.perkRepairMasteryEffect(25 + lv / 40));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "repair_super_repair",
            SkillsCopy.perkRepairSuperRepairName(),
            SkillsCopy.perkRepairSuperRepairDescription()),
        lv -> SkillsCopy.perkRepairSuperRepairEffect(pct(lv / 4000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "repair_arcane_forging",
            SkillsCopy.perkRepairArcaneForgingName(),
            SkillsCopy.perkRepairArcaneForgingDescription()),
        lv ->
            SkillsCopy.perkRepairArcaneForgingEffect(pct(SkillPerks.arcaneForgingKeepChance(lv))));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_armorsmith",
            SkillsCopy.perkRepairSpec1ArmorsmithName(),
            SkillsCopy.perkRepairSpec1ArmorsmithDescription()),
        lv -> SkillsCopy.perkRepairSpec1ArmorsmithEffect(pct(0.12 + lv / 6000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_weaponsmith",
            SkillsCopy.perkRepairSpec1WeaponsmithName(),
            SkillsCopy.perkRepairSpec1WeaponsmithDescription()),
        lv -> SkillsCopy.perkRepairSpec1WeaponsmithEffect(pct(0.12 + lv / 6000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "repair_spec1_thrifty",
            SkillsCopy.perkRepairSpec1ThriftyName(),
            SkillsCopy.perkRepairSpec1ThriftyDescription()),
        lv -> SkillsCopy.perkRepairSpec1ThriftyEffect(pct(0.08 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_storm_smith",
            SkillsCopy.perkRepairSpec2StormSmithName(),
            SkillsCopy.perkRepairSpec2StormSmithDescription()),
        lv -> SkillsCopy.perkRepairSpec2StormSmithEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_tempering",
            SkillsCopy.perkRepairSpec2TemperingName(),
            SkillsCopy.perkRepairSpec2TemperingDescription()),
        lv -> SkillsCopy.perkRepairSpec2TemperingEffect(15 + lv / 25));
    reg.spec2(
        s,
        new PerkMeta(
            "repair_spec2_runeforged",
            SkillsCopy.perkRepairSpec2RuneforgedName(),
            SkillsCopy.perkRepairSpec2RuneforgedDescription()),
        lv -> SkillsCopy.perkRepairSpec2RuneforgedEffect());
  }

  private static void registerAlchemy(PerkRegistrar reg) {
    var s = Skill.ALCHEMY;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "alchemy_catalysis",
            SkillsCopy.perkAlchemyCatalysisName(),
            SkillsCopy.perkAlchemyCatalysisDescription()),
        lv -> SkillsCopy.perkAlchemyCatalysisEffect(mult(SkillPerks.brewingSpeedMultiplier(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "alchemy_concoctions",
            SkillsCopy.perkAlchemyConcoctionsName(),
            SkillsCopy.perkAlchemyConcoctionsDescription()),
        lv -> SkillsCopy.perkAlchemyConcoctionsEffect(pct(lv / 4000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "alchemy_potency",
            SkillsCopy.perkAlchemyPotencyName(),
            SkillsCopy.perkAlchemyPotencyDescription()),
        lv -> SkillsCopy.perkAlchemyPotencyEffect(pct(lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_brewer",
            SkillsCopy.perkAlchemySpec1BrewerName(),
            SkillsCopy.perkAlchemySpec1BrewerDescription()),
        lv -> SkillsCopy.perkAlchemySpec1BrewerEffect(pct(0.25 + lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_distiller",
            SkillsCopy.perkAlchemySpec1DistillerName(),
            SkillsCopy.perkAlchemySpec1DistillerDescription()),
        lv -> SkillsCopy.perkAlchemySpec1DistillerEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "alchemy_spec1_herbal_mix",
            SkillsCopy.perkAlchemySpec1HerbalMixName(),
            SkillsCopy.perkAlchemySpec1HerbalMixDescription()),
        lv -> SkillsCopy.perkAlchemySpec1HerbalMixEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_transmuter",
            SkillsCopy.perkAlchemySpec2TransmuterName(),
            SkillsCopy.perkAlchemySpec2TransmuterDescription()),
        lv -> SkillsCopy.perkAlchemySpec2TransmuterEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_splash_master",
            SkillsCopy.perkAlchemySpec2SplashMasterName(),
            SkillsCopy.perkAlchemySpec2SplashMasterDescription()),
        lv -> SkillsCopy.perkAlchemySpec2SplashMasterEffect(pct(0.20 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "alchemy_spec2_philosopher",
            SkillsCopy.perkAlchemySpec2PhilosopherName(),
            SkillsCopy.perkAlchemySpec2PhilosopherDescription()),
        lv -> SkillsCopy.perkAlchemySpec2PhilosopherEffect(pct(0.08 + lv / 8000.0)));
  }

  private static void registerSmelting(PerkRegistrar reg) {
    var s = Skill.SMELTING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "smelting_fuel_efficiency",
            SkillsCopy.perkSmeltingFuelEfficiencyName(),
            SkillsCopy.perkSmeltingFuelEfficiencyDescription()),
        lv -> SkillsCopy.perkSmeltingFuelEfficiencyEffect(pct(lv / 2000.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "smelting_second_smelt",
            SkillsCopy.perkSmeltingSecondSmeltName(),
            SkillsCopy.perkSmeltingSecondSmeltDescription()),
        lv -> SkillsCopy.perkSmeltingSecondSmeltEffect(pct(SkillPerks.doubleSmeltChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "smelting_flux_mining",
            SkillsCopy.perkSmeltingFluxMiningName(),
            SkillsCopy.perkSmeltingFluxMiningDescription()),
        lv -> SkillsCopy.perkSmeltingFluxMiningEffect(pct(SkillPerks.autoSmeltChance(lv))));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_foundry",
            SkillsCopy.perkSmeltingSpec1FoundryName(),
            SkillsCopy.perkSmeltingSpec1FoundryDescription()),
        lv -> SkillsCopy.perkSmeltingSpec1FoundryEffect(pct(0.06 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_stoker",
            SkillsCopy.perkSmeltingSpec1StokerName(),
            SkillsCopy.perkSmeltingSpec1StokerDescription()),
        lv -> SkillsCopy.perkSmeltingSpec1StokerEffect(pct(0.20 + lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "smelting_spec1_refiner",
            SkillsCopy.perkSmeltingSpec1RefinerName(),
            SkillsCopy.perkSmeltingSpec1RefinerDescription()),
        lv -> SkillsCopy.perkSmeltingSpec1RefinerEffect(pct(0.20 + lv / 4000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_blast_master",
            SkillsCopy.perkSmeltingSpec2BlastMasterName(),
            SkillsCopy.perkSmeltingSpec2BlastMasterDescription()),
        lv -> SkillsCopy.perkSmeltingSpec2BlastMasterEffect(pct(0.25 + lv / 4000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_slag_recovery",
            SkillsCopy.perkSmeltingSpec2SlagRecoveryName(),
            SkillsCopy.perkSmeltingSpec2SlagRecoveryDescription()),
        lv -> SkillsCopy.perkSmeltingSpec2SlagRecoveryEffect(pct(0.12 + lv / 6000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "smelting_spec2_volcanic",
            SkillsCopy.perkSmeltingSpec2VolcanicName(),
            SkillsCopy.perkSmeltingSpec2VolcanicDescription()),
        lv -> SkillsCopy.perkSmeltingSpec2VolcanicEffect(pct(0.05 + lv / 12_500.0)));
  }

  private static void registerSalvage(PerkRegistrar reg) {
    var s = Skill.SALVAGE;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "salvage_advanced",
            SkillsCopy.perkSalvageAdvancedName(),
            SkillsCopy.perkSalvageAdvancedDescription()),
        lv -> SkillsCopy.perkSalvageAdvancedEffect(pct(SkillPerks.salvageYieldMultiplier(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "salvage_arcane",
            SkillsCopy.perkSalvageArcaneName(),
            SkillsCopy.perkSalvageArcaneDescription()),
        lv -> SkillsCopy.perkSalvageArcaneEffect(pct(SkillPerks.arcaneSalvageChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "salvage_storm_craft",
            SkillsCopy.perkSalvageStormCraftName(),
            SkillsCopy.perkSalvageStormCraftDescription()),
        lv ->
            lv >= SalvageRules.STORM_SALVAGE_MIN_LEVEL
                ? SkillsCopy.perkSalvageStormCraftEffectUnlocked()
                : SkillsCopy.perkSalvageStormCraftEffectLocked(
                    SalvageRules.STORM_SALVAGE_MIN_LEVEL));
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_scrapper",
            SkillsCopy.perkSalvageSpec1ScrapperName(),
            SkillsCopy.perkSalvageSpec1ScrapperDescription()),
        lv -> SkillsCopy.perkSalvageSpec1ScrapperEffect(pct(0.10 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_disenchanter",
            SkillsCopy.perkSalvageSpec1DisenchanterName(),
            SkillsCopy.perkSalvageSpec1DisenchanterDescription()),
        lv -> SkillsCopy.perkSalvageSpec1DisenchanterEffect(pct(0.10 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "salvage_spec1_appraiser",
            SkillsCopy.perkSalvageSpec1AppraiserName(),
            SkillsCopy.perkSalvageSpec1AppraiserDescription()),
        lv -> SkillsCopy.perkSalvageSpec1AppraiserEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_storm_reclaim",
            SkillsCopy.perkSalvageSpec2StormReclaimName(),
            SkillsCopy.perkSalvageSpec2StormReclaimDescription()),
        lv -> SkillsCopy.perkSalvageSpec2StormReclaimEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_perfect_strip",
            SkillsCopy.perkSalvageSpec2PerfectStripName(),
            SkillsCopy.perkSalvageSpec2PerfectStripDescription()),
        lv -> SkillsCopy.perkSalvageSpec2PerfectStripEffect(pct(0.15 + lv / 6000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "salvage_spec2_forge_cycle",
            SkillsCopy.perkSalvageSpec2ForgeCycleName(),
            SkillsCopy.perkSalvageSpec2ForgeCycleDescription()),
        lv -> SkillsCopy.perkSalvageSpec2ForgeCycleEffect(pct(0.10 + lv / 8000.0)));
  }

  private static void registerCooking(PerkRegistrar reg) {
    var s = Skill.COOKING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "cooking_hearty_meals",
            SkillsCopy.perkCookingHeartyMealsName(),
            SkillsCopy.perkCookingHeartyMealsDescription()),
        lv -> SkillsCopy.perkCookingHeartyMealsEffect(val(SkillPerks.cookingSaturationBonus(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "cooking_double_servings",
            SkillsCopy.perkCookingDoubleServingsName(),
            SkillsCopy.perkCookingDoubleServingsDescription()),
        lv -> SkillsCopy.perkCookingDoubleServingsEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "cooking_gourmet",
            SkillsCopy.perkCookingGourmetName(),
            SkillsCopy.perkCookingGourmetDescription()),
        lv -> SkillsCopy.perkCookingGourmetEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_baker",
            SkillsCopy.perkCookingSpec1BakerName(),
            SkillsCopy.perkCookingSpec1BakerDescription()),
        lv ->
            SkillsCopy.perkCookingSpec1BakerEffect(
                val(1.0 + SkillPerks.cookingSaturationBonus(lv) * 0.5)));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_roastmaster",
            SkillsCopy.perkCookingSpec1RoastmasterName(),
            SkillsCopy.perkCookingSpec1RoastmasterDescription()),
        lv -> SkillsCopy.perkCookingSpec1RoastmasterEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "cooking_spec1_provisioner",
            SkillsCopy.perkCookingSpec1ProvisionerName(),
            SkillsCopy.perkCookingSpec1ProvisionerDescription()),
        lv -> SkillsCopy.perkCookingSpec1ProvisionerEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_feast_chef",
            SkillsCopy.perkCookingSpec2FeastChefName(),
            SkillsCopy.perkCookingSpec2FeastChefDescription()),
        lv -> SkillsCopy.perkCookingSpec2FeastChefEffect(6 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_energizing",
            SkillsCopy.perkCookingSpec2EnergizingName(),
            SkillsCopy.perkCookingSpec2EnergizingDescription()),
        lv -> SkillsCopy.perkCookingSpec2EnergizingEffect(4 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "cooking_spec2_iron_stomach",
            SkillsCopy.perkCookingSpec2IronStomachName(),
            SkillsCopy.perkCookingSpec2IronStomachDescription()),
        lv -> SkillsCopy.perkCookingSpec2IronStomachEffect());
  }
}
