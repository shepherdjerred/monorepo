package com.shepherdjerred.thestorm.advancements.domain;

import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Copy;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.spell;

import java.util.List;

/** Ordered advancement definitions for spellcore copy. */
final class SpellCoreCatalogParts {
  private SpellCoreCatalogParts() {}

  static void spellsCoreAndBatch2Part1(List<AdvancementDef> out) {
    spell(
        out,
        "mark",
        new Copy(
            AdvancementsCopy.spellsMarkTitle(),
            AdvancementsCopy.spellsMarkDescription(),
            "minecraft:compass"));
    spell(
        out,
        "recall",
        new Copy(
            AdvancementsCopy.spellsRecallTitle(),
            AdvancementsCopy.spellsRecallDescription(),
            "minecraft:ender_pearl"));
    spell(
        out,
        "haste",
        new Copy(
            AdvancementsCopy.spellsHasteTitle(),
            AdvancementsCopy.spellsHasteDescription(),
            "minecraft:sugar"));
    spell(
        out,
        "firenova",
        new Copy(
            AdvancementsCopy.spellsFirenovaTitle(),
            AdvancementsCopy.spellsFirenovaDescription(),
            "minecraft:fire_charge"));
    spell(
        out,
        "cripple",
        new Copy(
            AdvancementsCopy.spellsCrippleTitle(),
            AdvancementsCopy.spellsCrippleDescription(),
            "minecraft:spider_eye"));
    spell(
        out,
        "confusion",
        new Copy(
            AdvancementsCopy.spellsConfusionTitle(),
            AdvancementsCopy.spellsConfusionDescription(),
            "minecraft:fermented_spider_eye"));
    spell(
        out,
        "roar",
        new Copy(
            AdvancementsCopy.spellsRoarTitle(),
            AdvancementsCopy.spellsRoarDescription(),
            "minecraft:goat_horn"));
    spell(
        out,
        "silence",
        new Copy(
            AdvancementsCopy.spellsSilenceTitle(),
            AdvancementsCopy.spellsSilenceDescription(),
            "minecraft:sculk"));
    spell(
        out,
        "dowse",
        new Copy(
            AdvancementsCopy.spellsDowseTitle(),
            AdvancementsCopy.spellsDowseDescription(),
            "minecraft:bucket"));
    spell(
        out,
        "cleanse",
        new Copy(
            AdvancementsCopy.spellsCleanseTitle(),
            AdvancementsCopy.spellsCleanseDescription(),
            "minecraft:milk_bucket"));
    spell(
        out,
        "phase",
        new Copy(
            AdvancementsCopy.spellsPhaseTitle(),
            AdvancementsCopy.spellsPhaseDescription(),
            "minecraft:chorus_fruit"));
    spell(
        out,
        "wall",
        new Copy(
            AdvancementsCopy.spellsWallTitle(),
            AdvancementsCopy.spellsWallDescription(),
            "minecraft:cobblestone"));
  }

  static void spellsCoreAndBatch2Part2(List<AdvancementDef> out) {
    spell(
        out,
        "geyser",
        new Copy(
            AdvancementsCopy.spellsGeyserTitle(),
            AdvancementsCopy.spellsGeyserDescription(),
            "minecraft:prismarine_crystals"));
    spell(
        out,
        "stealth",
        new Copy(
            AdvancementsCopy.spellsStealthTitle(),
            AdvancementsCopy.spellsStealthDescription(),
            "minecraft:phantom_membrane"));
    spell(
        out,
        "farm",
        new Copy(
            AdvancementsCopy.spellsFarmTitle(),
            AdvancementsCopy.spellsFarmDescription(),
            "minecraft:wheat"));
    spell(
        out,
        "forcepush",
        new Copy(
            AdvancementsCopy.spellsForcepushTitle(),
            AdvancementsCopy.spellsForcepushDescription(),
            "minecraft:piston"));
    spell(
        out,
        "disarm",
        new Copy(
            AdvancementsCopy.spellsDisarmTitle(),
            AdvancementsCopy.spellsDisarmDescription(),
            "minecraft:shears"));
    spell(
        out,
        "shadowstep",
        new Copy(
            AdvancementsCopy.spellsShadowstepTitle(),
            AdvancementsCopy.spellsShadowstepDescription(),
            "minecraft:ender_eye"));
    spell(
        out,
        "divine",
        new Copy(
            AdvancementsCopy.spellsDivineTitle(),
            AdvancementsCopy.spellsDivineDescription(),
            "minecraft:glowstone_dust"));
    spell(
        out,
        "leap",
        new Copy(
            AdvancementsCopy.spellsLeapTitle(),
            AdvancementsCopy.spellsLeapDescription(),
            "minecraft:rabbit_foot"));
    spell(
        out,
        "dawn",
        new Copy(
            AdvancementsCopy.spellsDawnTitle(),
            AdvancementsCopy.spellsDawnDescription(),
            "minecraft:clock"));
    spell(
        out,
        "dusk",
        new Copy(
            AdvancementsCopy.spellsDuskTitle(),
            AdvancementsCopy.spellsDuskDescription(),
            "minecraft:candle"));
    spell(
        out,
        "freeze",
        new Copy(
            AdvancementsCopy.spellsFreezeTitle(),
            AdvancementsCopy.spellsFreezeDescription(),
            "minecraft:ice"));
    spell(
        out,
        "drainlife",
        new Copy(
            AdvancementsCopy.spellsDrainlifeTitle(),
            AdvancementsCopy.spellsDrainlifeDescription(),
            "minecraft:ghast_tear"));
  }

  static void spellsCoreAndBatch2Part3(List<AdvancementDef> out) {
    spell(
        out,
        "blink",
        new Copy(
            AdvancementsCopy.spellsBlinkTitle(),
            AdvancementsCopy.spellsBlinkDescription(),
            "minecraft:amethyst_shard"));
    spell(
        out,
        "carpet",
        new Copy(
            AdvancementsCopy.spellsCarpetTitle(),
            AdvancementsCopy.spellsCarpetDescription(),
            "minecraft:moss_carpet"));
    spell(
        out,
        "entomb",
        new Copy(
            AdvancementsCopy.spellsEntombTitle(),
            AdvancementsCopy.spellsEntombDescription(),
            "minecraft:dirt"));
    spell(
        out,
        "purge",
        new Copy(
            AdvancementsCopy.spellsPurgeTitle(),
            AdvancementsCopy.spellsPurgeDescription(),
            "minecraft:glass_bottle"));
    spell(
        out,
        "stormcall",
        new Copy(
            AdvancementsCopy.spellsStormcallTitle(),
            AdvancementsCopy.spellsStormcallDescription(),
            "minecraft:lightning_rod"));
    spell(
        out,
        "ward",
        new Copy(
            AdvancementsCopy.spellsWardTitle(),
            AdvancementsCopy.spellsWardDescription(),
            "minecraft:shield"));
    spell(
        out,
        "thunderclap",
        new Copy(
            AdvancementsCopy.spellsThunderclapTitle(),
            AdvancementsCopy.spellsThunderclapDescription(),
            "minecraft:breeze_rod"));
    spell(
        out,
        "chainlightning",
        new Copy(
            AdvancementsCopy.spellsChainlightningTitle(),
            AdvancementsCopy.spellsChainlightningDescription(),
            "minecraft:iron_chain"));
    // Spells batch 2
    spell(
        out,
        "glimmer",
        new Copy(
            AdvancementsCopy.spellsGlimmerTitle(),
            AdvancementsCopy.spellsGlimmerDescription(),
            "minecraft:glow_ink_sac"));
    spell(
        out,
        "snare",
        new Copy(
            AdvancementsCopy.spellsSnareTitle(),
            AdvancementsCopy.spellsSnareDescription(),
            "minecraft:cobweb"));
    spell(
        out,
        "pebble",
        new Copy(
            AdvancementsCopy.spellsPebbleTitle(),
            AdvancementsCopy.spellsPebbleDescription(),
            "minecraft:flint"));
    spell(
        out,
        "bubble",
        new Copy(
            AdvancementsCopy.spellsBubbleTitle(),
            AdvancementsCopy.spellsBubbleDescription(),
            "minecraft:nautilus_shell"));
  }

  static void spellsCoreAndBatch2Part4(List<AdvancementDef> out) {
    spell(
        out,
        "lullaby",
        new Copy(
            AdvancementsCopy.spellsLullabyTitle(),
            AdvancementsCopy.spellsLullabyDescription(),
            "minecraft:note_block"));
    spell(
        out,
        "enderpocket",
        new Copy(
            AdvancementsCopy.spellsEnderpocketTitle(),
            AdvancementsCopy.spellsEnderpocketDescription(),
            "minecraft:ender_chest"));
    spell(
        out,
        "ember",
        new Copy(
            AdvancementsCopy.spellsEmberTitle(),
            AdvancementsCopy.spellsEmberDescription(),
            "minecraft:fire_charge"));
    spell(
        out,
        "frostbolt",
        new Copy(
            AdvancementsCopy.spellsFrostboltTitle(),
            AdvancementsCopy.spellsFrostboltDescription(),
            "minecraft:blue_ice"));
    spell(
        out,
        "swap",
        new Copy(
            AdvancementsCopy.spellsSwapTitle(),
            AdvancementsCopy.spellsSwapDescription(),
            "minecraft:ender_eye"));
    spell(
        out,
        "quake",
        new Copy(
            AdvancementsCopy.spellsQuakeTitle(),
            AdvancementsCopy.spellsQuakeDescription(),
            "minecraft:mace"));
    spell(
        out,
        "pillar",
        new Copy(
            AdvancementsCopy.spellsPillarTitle(),
            AdvancementsCopy.spellsPillarDescription(),
            "minecraft:pointed_dripstone"));
    spell(
        out,
        "charm",
        new Copy(
            AdvancementsCopy.spellsCharmTitle(),
            AdvancementsCopy.spellsCharmDescription(),
            "minecraft:poppy"));
    spell(
        out,
        "fear",
        new Copy(
            AdvancementsCopy.spellsFearTitle(),
            AdvancementsCopy.spellsFearDescription(),
            "minecraft:skeleton_skull"));
    spell(
        out,
        "rally",
        new Copy(
            AdvancementsCopy.spellsRallyTitle(),
            AdvancementsCopy.spellsRallyDescription(),
            "minecraft:bell"));
    spell(
        out,
        "transfuse",
        new Copy(
            AdvancementsCopy.spellsTransfuseTitle(),
            AdvancementsCopy.spellsTransfuseDescription(),
            "minecraft:red_dye"));
    spell(
        out,
        "harvest",
        new Copy(
            AdvancementsCopy.spellsHarvestTitle(),
            AdvancementsCopy.spellsHarvestDescription(),
            "minecraft:golden_hoe"));
  }

  static void spellsCoreAndBatch2Part5(List<AdvancementDef> out) {
    spell(
        out,
        "dome",
        new Copy(
            AdvancementsCopy.spellsDomeTitle(),
            AdvancementsCopy.spellsDomeDescription(),
            "minecraft:glass"));
    spell(
        out,
        "stairway",
        new Copy(
            AdvancementsCopy.spellsStairwayTitle(),
            AdvancementsCopy.spellsStairwayDescription(),
            "minecraft:stone_stairs"));
    spell(
        out,
        "echo",
        new Copy(
            AdvancementsCopy.spellsEchoTitle(),
            AdvancementsCopy.spellsEchoDescription(),
            "minecraft:calibrated_sculk_sensor"));
    spell(
        out,
        "levitate",
        new Copy(
            AdvancementsCopy.spellsLevitateTitle(),
            AdvancementsCopy.spellsLevitateDescription(),
            "minecraft:feather"));
  }
}
