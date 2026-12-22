package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.val;

/** Perk definitions for the five Gathering skills. */
final class GatheringPerks {

  private GatheringPerks() {}

  static void register(PerkRegistrar reg) {
    registerMining(reg);
    registerWoodcutting(reg);
    registerExcavation(reg);
    registerHerbalism(reg);
    registerFishing(reg);
  }

  private static void registerMining(PerkRegistrar reg) {
    var s = Skill.MINING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "mining_double_drops",
            SkillsCopy.perkMiningDoubleDropsName(),
            SkillsCopy.perkMiningDoubleDropsDescription()),
        lv -> SkillsCopy.perkMiningDoubleDropsEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "mining_blast_mining",
            SkillsCopy.perkMiningBlastMiningName(),
            SkillsCopy.perkMiningBlastMiningDescription()),
        lv -> SkillsCopy.perkMiningBlastMiningEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "mining_deep_vein",
            SkillsCopy.perkMiningDeepVeinName(),
            SkillsCopy.perkMiningDeepVeinDescription()),
        lv -> SkillsCopy.perkMiningDeepVeinEffect(pct(lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_prospecting",
            SkillsCopy.perkMiningSpec1ProspectingName(),
            SkillsCopy.perkMiningSpec1ProspectingDescription()),
        lv -> SkillsCopy.perkMiningSpec1ProspectingEffect(pct(0.05 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_tunneling",
            SkillsCopy.perkMiningSpec1TunnelingName(),
            SkillsCopy.perkMiningSpec1TunnelingDescription()),
        lv -> SkillsCopy.perkMiningSpec1TunnelingEffect(3 + lv / 200));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_quarry",
            SkillsCopy.perkMiningSpec1QuarryName(),
            SkillsCopy.perkMiningSpec1QuarryDescription()),
        lv -> SkillsCopy.perkMiningSpec1QuarryEffect(pct(0.10 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_autosmelt",
            SkillsCopy.perkMiningSpec2AutosmeltName(),
            SkillsCopy.perkMiningSpec2AutosmeltDescription()),
        lv -> SkillsCopy.perkMiningSpec2AutosmeltEffect(pct(SkillPerks.autoSmeltChance(lv))));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_delicate",
            SkillsCopy.perkMiningSpec2DelicateName(),
            SkillsCopy.perkMiningSpec2DelicateDescription()),
        lv -> SkillsCopy.perkMiningSpec2DelicateEffect(pct(0.04 + lv / 10_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_seismic",
            SkillsCopy.perkMiningSpec2SeismicName(),
            SkillsCopy.perkMiningSpec2SeismicDescription()),
        lv -> SkillsCopy.perkMiningSpec2SeismicEffect(2 + lv / 250));
  }

  private static void registerWoodcutting(PerkRegistrar reg) {
    var s = Skill.WOODCUTTING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "woodcutting_double_drops",
            SkillsCopy.perkWoodcuttingDoubleDropsName(),
            SkillsCopy.perkWoodcuttingDoubleDropsDescription()),
        lv -> SkillsCopy.perkWoodcuttingDoubleDropsEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "woodcutting_leaf_blower",
            SkillsCopy.perkWoodcuttingLeafBlowerName(),
            SkillsCopy.perkWoodcuttingLeafBlowerDescription()),
        lv -> SkillsCopy.perkWoodcuttingLeafBlowerEffect());
    reg.constant(
        s,
        400,
        new PerkMeta(
            "woodcutting_forest_steward",
            SkillsCopy.perkWoodcuttingForestStewardName(),
            SkillsCopy.perkWoodcuttingForestStewardDescription()),
        lv -> SkillsCopy.perkWoodcuttingForestStewardEffect(pct(0.25 + lv / 2000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_sawyer",
            SkillsCopy.perkWoodcuttingSpec1SawyerName(),
            SkillsCopy.perkWoodcuttingSpec1SawyerDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec1SawyerEffect(pct(0.05 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_arborist",
            SkillsCopy.perkWoodcuttingSpec1ArboristName(),
            SkillsCopy.perkWoodcuttingSpec1ArboristDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec1ArboristEffect(pct(0.15 + lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_feller",
            SkillsCopy.perkWoodcuttingSpec1FellerName(),
            SkillsCopy.perkWoodcuttingSpec1FellerDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec1FellerEffect(3 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_heartwood",
            SkillsCopy.perkWoodcuttingSpec2HeartwoodName(),
            SkillsCopy.perkWoodcuttingSpec2HeartwoodDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec2HeartwoodEffect(pct(0.05 + lv / 10_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_charcoal",
            SkillsCopy.perkWoodcuttingSpec2CharcoalName(),
            SkillsCopy.perkWoodcuttingSpec2CharcoalDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec2CharcoalEffect(pct(SkillPerks.autoSmeltChance(lv))));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_canopy",
            SkillsCopy.perkWoodcuttingSpec2CanopyName(),
            SkillsCopy.perkWoodcuttingSpec2CanopyDescription()),
        lv -> SkillsCopy.perkWoodcuttingSpec2CanopyEffect(8 + lv / 100));
  }

  private static void registerExcavation(PerkRegistrar reg) {
    var s = Skill.EXCAVATION;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "excavation_treasure_hunter",
            SkillsCopy.perkExcavationTreasureHunterName(),
            SkillsCopy.perkExcavationTreasureHunterDescription()),
        lv -> SkillsCopy.perkExcavationTreasureHunterEffect(pct(0.02 + lv / 12_500.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "excavation_double_drops",
            SkillsCopy.perkExcavationDoubleDropsName(),
            SkillsCopy.perkExcavationDoubleDropsDescription()),
        lv -> SkillsCopy.perkExcavationDoubleDropsEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "excavation_relic_sense",
            SkillsCopy.perkExcavationRelicSenseName(),
            SkillsCopy.perkExcavationRelicSenseDescription()),
        lv -> SkillsCopy.perkExcavationRelicSenseEffect(pct(lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_prospector",
            SkillsCopy.perkExcavationSpec1ProspectorName(),
            SkillsCopy.perkExcavationSpec1ProspectorDescription()),
        lv -> SkillsCopy.perkExcavationSpec1ProspectorEffect(pct(0.06 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_archaeologist",
            SkillsCopy.perkExcavationSpec1ArchaeologistName(),
            SkillsCopy.perkExcavationSpec1ArchaeologistDescription()),
        lv -> SkillsCopy.perkExcavationSpec1ArchaeologistEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_dredger",
            SkillsCopy.perkExcavationSpec1DredgerName(),
            SkillsCopy.perkExcavationSpec1DredgerDescription()),
        lv -> SkillsCopy.perkExcavationSpec1DredgerEffect(pct(0.10 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_storm_seeker",
            SkillsCopy.perkExcavationSpec2StormSeekerName(),
            SkillsCopy.perkExcavationSpec2StormSeekerDescription()),
        lv -> SkillsCopy.perkExcavationSpec2StormSeekerEffect(pct(0.15 + lv / 4000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_giga_yield",
            SkillsCopy.perkExcavationSpec2GigaYieldName(),
            SkillsCopy.perkExcavationSpec2GigaYieldDescription()),
        lv -> SkillsCopy.perkExcavationSpec2GigaYieldEffect());
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_sifter",
            SkillsCopy.perkExcavationSpec2SifterName(),
            SkillsCopy.perkExcavationSpec2SifterDescription()),
        lv -> SkillsCopy.perkExcavationSpec2SifterEffect(pct(0.08 + lv / 8000.0)));
  }

  private static void registerHerbalism(PerkRegistrar reg) {
    var s = Skill.HERBALISM;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "herbalism_green_thumb",
            SkillsCopy.perkHerbalismGreenThumbName(),
            SkillsCopy.perkHerbalismGreenThumbDescription()),
        lv -> SkillsCopy.perkHerbalismGreenThumbEffect(pct(0.20 + lv / 1250.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "herbalism_double_drops",
            SkillsCopy.perkHerbalismDoubleDropsName(),
            SkillsCopy.perkHerbalismDoubleDropsDescription()),
        lv -> SkillsCopy.perkHerbalismDoubleDropsEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "herbalism_shroom_thumb",
            SkillsCopy.perkHerbalismShroomThumbName(),
            SkillsCopy.perkHerbalismShroomThumbDescription()),
        lv -> SkillsCopy.perkHerbalismShroomThumbEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_agronomist",
            SkillsCopy.perkHerbalismSpec1AgronomistName(),
            SkillsCopy.perkHerbalismSpec1AgronomistDescription()),
        lv -> SkillsCopy.perkHerbalismSpec1AgronomistEffect(1 + lv / 500));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_botanist",
            SkillsCopy.perkHerbalismSpec1BotanistName(),
            SkillsCopy.perkHerbalismSpec1BotanistDescription()),
        lv -> SkillsCopy.perkHerbalismSpec1BotanistEffect(pct(0.10 + lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_forager",
            SkillsCopy.perkHerbalismSpec1ForagerName(),
            SkillsCopy.perkHerbalismSpec1ForagerDescription()),
        lv ->
            SkillsCopy.perkHerbalismSpec1ForagerEffect(
                val(SkillPerks.cookingSaturationBonus(lv) * 0.5)));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_verdant_aura",
            SkillsCopy.perkHerbalismSpec2VerdantAuraName(),
            SkillsCopy.perkHerbalismSpec2VerdantAuraDescription()),
        lv -> SkillsCopy.perkHerbalismSpec2VerdantAuraEffect(pct(0.08 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_golden_crop",
            SkillsCopy.perkHerbalismSpec2GoldenCropName(),
            SkillsCopy.perkHerbalismSpec2GoldenCropDescription()),
        lv -> SkillsCopy.perkHerbalismSpec2GoldenCropEffect(pct(0.03 + lv / 15_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_blossom",
            SkillsCopy.perkHerbalismSpec2BlossomName(),
            SkillsCopy.perkHerbalismSpec2BlossomDescription()),
        lv -> SkillsCopy.perkHerbalismSpec2BlossomEffect(pct(0.06 + lv / 10_000.0)));
  }

  private static void registerFishing(PerkRegistrar reg) {
    var s = Skill.FISHING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "fishing_treasure_hunter",
            SkillsCopy.perkFishingTreasureHunterName(),
            SkillsCopy.perkFishingTreasureHunterDescription()),
        lv -> SkillsCopy.perkFishingTreasureHunterEffect(pct(0.05 + lv / 5000.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "fishing_magic_hunter",
            SkillsCopy.perkFishingMagicHunterName(),
            SkillsCopy.perkFishingMagicHunterDescription()),
        lv -> SkillsCopy.perkFishingMagicHunterEffect(pct(lv / 5000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "fishing_master_angler",
            SkillsCopy.perkFishingMasterAnglerName(),
            SkillsCopy.perkFishingMasterAnglerDescription()),
        lv -> SkillsCopy.perkFishingMasterAnglerEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_trawler",
            SkillsCopy.perkFishingSpec1TrawlerName(),
            SkillsCopy.perkFishingSpec1TrawlerDescription()),
        lv -> SkillsCopy.perkFishingSpec1TrawlerEffect(pct(SkillPerks.extraDropChance(lv))));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_salvager",
            SkillsCopy.perkFishingSpec1SalvagerName(),
            SkillsCopy.perkFishingSpec1SalvagerDescription()),
        lv -> SkillsCopy.perkFishingSpec1SalvagerEffect(pct(0.10 + lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_quick_cast",
            SkillsCopy.perkFishingSpec1QuickCastName(),
            SkillsCopy.perkFishingSpec1QuickCastDescription()),
        lv -> SkillsCopy.perkFishingSpec1QuickCastEffect(pct(0.12 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_storm_angler",
            SkillsCopy.perkFishingSpec2StormAnglerName(),
            SkillsCopy.perkFishingSpec2StormAnglerDescription()),
        lv -> SkillsCopy.perkFishingSpec2StormAnglerEffect(pct(0.15 + lv / 4000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_deep_sea",
            SkillsCopy.perkFishingSpec2DeepSeaName(),
            SkillsCopy.perkFishingSpec2DeepSeaDescription()),
        lv -> SkillsCopy.perkFishingSpec2DeepSeaEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_leviathan",
            SkillsCopy.perkFishingSpec2LeviathanName(),
            SkillsCopy.perkFishingSpec2LeviathanDescription()),
        lv -> SkillsCopy.perkFishingSpec2LeviathanEffect(pct(0.08 + lv / 8000.0)));
  }
}
