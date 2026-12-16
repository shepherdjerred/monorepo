package com.shepherdjerred.thestorm.advancements.domain;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The Storm advancement tabs. The JSON files under {@code datapacks/quiet-iron-pick} match this
 * list. They share that pack with the quiet iron-pick override.
 */
public final class Catalog {

  public static final String NAMESPACE = "thestorm";

  // Assigned before ALL. Class init calls build(), and build() reads these numerals.
  private static final String[] ROMAN = {"I", "II", "III", "IV", "V"};

  private static final List<AdvancementDef> ALL = List.copyOf(validate(build()));

  private Catalog() {}

  public static List<AdvancementDef> all() {
    return ALL;
  }

  private static List<AdvancementDef> build() {
    var out = new ArrayList<AdvancementDef>();
    survivalRoot(out);
    survivalAdditions(out);
    tracks(out);
    skills(out);
    spells(out);
    arenaAndSearch(out);
    gameAdditions(out);
    return out;
  }

  private static void survivalRoot(List<AdvancementDef> out) {
    root(
        out,
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalRootTitle(),
            AdvancementsCopy.survivalRootDescription(),
            "minecraft:lightning_rod"),
        "minecraft:block/deepslate");
    child(
        out,
        "a_survival/home",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalHomeTitle(),
            AdvancementsCopy.survivalHomeDescription(),
            "minecraft:red_bed"));
    child(
        out,
        "a_survival/lock",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalLockTitle(),
            AdvancementsCopy.survivalLockDescription(),
            "minecraft:iron_door"));
    chain(
        out,
        "a_survival",
        "a_survival/quest",
        new Lines(
            List.of("1", "10", "25", "50", "100"),
            AdvancementsCopy.survivalQuestTitles(),
            AdvancementsCopy.survivalQuestDescriptions(),
            List.of(
                "minecraft:writable_book",
                "minecraft:book",
                "minecraft:enchanted_book",
                "minecraft:knowledge_book",
                "minecraft:written_book")));
    child(
        out,
        "a_survival/quest/5",
        "a_survival/quest/1",
        new Copy(
            AdvancementsCopy.survivalQuestFiveTitle(),
            AdvancementsCopy.survivalQuestFiveDescription(),
            "minecraft:book"));
    child(
        out,
        "a_survival/quest/20",
        "a_survival/quest/10",
        new Copy(
            AdvancementsCopy.survivalQuestTwentyTitle(),
            AdvancementsCopy.survivalQuestTwentyDescription(),
            "minecraft:map"));
    for (var milestone : QuestMilestones.definitions()) {
      child(
          out,
          "a_survival/journal/" + milestone.id(),
          "a_survival",
          new Copy(milestone.title(), milestone.description(), milestone.icon()));
    }
    chain(
        out,
        "a_survival",
        "a_survival/town",
        new Lines(
            List.of("settled", "1", "25", "50", "100", "200"),
            AdvancementsCopy.survivalTownTitles(),
            AdvancementsCopy.survivalTownDescriptions(),
            List.of(
                "minecraft:oak_door",
                "minecraft:grass_block",
                "minecraft:bricks",
                "minecraft:bell",
                "minecraft:lodestone",
                "minecraft:beacon")));
    chain(
        out,
        "a_survival",
        "a_survival/shard",
        new Lines(
            List.of("1", "2", "3", "4", "5"),
            AdvancementsCopy.survivalShardTitles(),
            AdvancementsCopy.survivalShardDescriptions(),
            List.of(
                "minecraft:amethyst_shard",
                "minecraft:prismarine_shard",
                "minecraft:echo_shard",
                "minecraft:nether_star",
                "minecraft:heart_of_the_sea")));
    child(
        out,
        "a_survival/shard_weapon",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalShardWeaponTitle(),
            AdvancementsCopy.survivalShardWeaponDescription(),
            "minecraft:diamond_sword"));
    child(
        out,
        "a_survival/shard_armor",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalShardArmorTitle(),
            AdvancementsCopy.survivalShardArmorDescription(),
            "minecraft:diamond_chestplate"));
    child(
        out,
        "a_survival/stormforged",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalStormforgedTitle(),
            AdvancementsCopy.survivalStormforgedDescription(),
            "minecraft:nether_star"));
  }

  private static void tracks(List<AdvancementDef> out) {
    root(
        out,
        "b_tracks",
        new Copy(
            AdvancementsCopy.tracksRootTitle(),
            AdvancementsCopy.tracksRootDescription(),
            "minecraft:experience_bottle"),
        "minecraft:block/bookshelf");
    track(
        out,
        new Series(
            "shopkeeper",
            AdvancementsCopy.tracksShopkeeperName(),
            AdvancementsCopy.tracksShopkeeperTitles(),
            "minecraft:emerald"));
    track(
        out,
        new Series(
            "mechanic",
            AdvancementsCopy.tracksMechanicName(),
            AdvancementsCopy.tracksMechanicTitles(),
            "minecraft:redstone"));
    track(
        out,
        new Series(
            "spellcaster",
            AdvancementsCopy.tracksSpellcasterName(),
            AdvancementsCopy.tracksSpellcasterTitles(),
            "minecraft:blaze_powder"));
    track(
        out,
        new Series(
            "governor",
            AdvancementsCopy.tracksGovernorName(),
            AdvancementsCopy.tracksGovernorTitles(),
            "minecraft:golden_helmet"));
  }

  private static void skills(List<AdvancementDef> out) {
    root(
        out,
        "c_skills",
        new Copy(
            AdvancementsCopy.skillsRootTitle(),
            AdvancementsCopy.skillsRootDescription(),
            "minecraft:iron_pickaxe"),
        "minecraft:block/stone");
    skill(
        out,
        new Series(
            "mining",
            AdvancementsCopy.skillsMiningName(),
            AdvancementsCopy.skillsMiningTitles(),
            "minecraft:iron_pickaxe"));
    skill(
        out,
        new Series(
            "woodcutting",
            AdvancementsCopy.skillsWoodcuttingName(),
            AdvancementsCopy.skillsWoodcuttingTitles(),
            "minecraft:iron_axe"));
    skill(
        out,
        new Series(
            "excavation",
            AdvancementsCopy.skillsExcavationName(),
            AdvancementsCopy.skillsExcavationTitles(),
            "minecraft:iron_shovel"));
    skill(
        out,
        new Series(
            "herbalism",
            AdvancementsCopy.skillsHerbalismName(),
            AdvancementsCopy.skillsHerbalismTitles(),
            "minecraft:wheat"));
    skill(
        out,
        new Series(
            "fishing",
            AdvancementsCopy.skillsFishingName(),
            AdvancementsCopy.skillsFishingTitles(),
            "minecraft:fishing_rod"));
    skill(
        out,
        new Series(
            "swords",
            AdvancementsCopy.skillsSwordsName(),
            AdvancementsCopy.skillsSwordsTitles(),
            "minecraft:iron_sword"));
    skill(
        out,
        new Series(
            "axes",
            AdvancementsCopy.skillsAxesName(),
            AdvancementsCopy.skillsAxesTitles(),
            "minecraft:diamond_axe"));
    skill(
        out,
        new Series(
            "archery",
            AdvancementsCopy.skillsArcheryName(),
            AdvancementsCopy.skillsArcheryTitles(),
            "minecraft:bow"));
    skill(
        out,
        new Series(
            "unarmed",
            AdvancementsCopy.skillsUnarmedName(),
            AdvancementsCopy.skillsUnarmedTitles(),
            "minecraft:leather"));
    skill(
        out,
        new Series(
            "acrobatics",
            AdvancementsCopy.skillsAcrobaticsName(),
            AdvancementsCopy.skillsAcrobaticsTitles(),
            "minecraft:feather"));
    skill(
        out,
        new Series(
            "repair",
            AdvancementsCopy.skillsRepairName(),
            AdvancementsCopy.skillsRepairTitles(),
            "minecraft:anvil"));
    skill(
        out,
        new Series(
            "taming",
            AdvancementsCopy.skillsTamingName(),
            AdvancementsCopy.skillsTamingTitles(),
            "minecraft:bone"));
    skill(
        out,
        new Series(
            "alchemy",
            AdvancementsCopy.skillsAlchemyName(),
            AdvancementsCopy.skillsAlchemyTitles(),
            "minecraft:brewing_stand"));
    skill(
        out,
        new Series(
            "smelting",
            AdvancementsCopy.skillsSmeltingName(),
            AdvancementsCopy.skillsSmeltingTitles(),
            "minecraft:blast_furnace"));
    skill(
        out,
        new Series(
            "salvage",
            AdvancementsCopy.skillsSalvageName(),
            AdvancementsCopy.skillsSalvageTitles(),
            "minecraft:gold_block"));
    skill(
        out,
        new Series(
            "cooking",
            AdvancementsCopy.skillsCookingName(),
            AdvancementsCopy.skillsCookingTitles(),
            "minecraft:campfire"));
    skill(
        out,
        new Series(
            "arcana",
            AdvancementsCopy.skillsArcanaName(),
            AdvancementsCopy.skillsArcanaTitles(),
            "minecraft:enchanting_table"));
    skill(
        out,
        new Series(
            "exploration",
            AdvancementsCopy.skillsExplorationName(),
            AdvancementsCopy.skillsExplorationTitles(),
            "minecraft:compass"));
    skill(
        out,
        new Series(
            "seafaring",
            AdvancementsCopy.skillsSeafaringName(),
            AdvancementsCopy.skillsSeafaringTitles(),
            "minecraft:trident"));
    skill(
        out,
        new Series(
            "trading",
            AdvancementsCopy.skillsTradingName(),
            AdvancementsCopy.skillsTradingTitles(),
            "minecraft:emerald"));
    for (var count : new int[] {5, 10, 20}) {
      child(
          out,
          "c_skills/breadth/50_" + count,
          "c_skills",
          new Copy(
              AdvancementsCopy.skillsBreadthFiftyTitle(count),
              AdvancementsCopy.skillsBreadthFiftyDescription(count),
              "minecraft:experience_bottle"));
    }
    child(
        out,
        "c_skills/breadth/250_5",
        "c_skills",
        new Copy(
            AdvancementsCopy.skillsBreadthTwoFiftyTitle(),
            AdvancementsCopy.skillsBreadthTwoFiftyDescription(),
            "minecraft:experience_bottle"));
  }

  private static void spells(List<AdvancementDef> out) {
    root(
        out,
        "d_spells",
        new Copy(
            AdvancementsCopy.spellsRootTitle(),
            AdvancementsCopy.spellsRootDescription(),
            "minecraft:blaze_rod"),
        "minecraft:block/amethyst_block");
    child(
        out,
        "d_spells/first",
        "d_spells",
        new Copy(
            AdvancementsCopy.spellsFirstTitle(),
            AdvancementsCopy.spellsFirstDescription(),
            "minecraft:blaze_rod"));
    for (var count : new int[] {5, 20, 50}) {
      child(
          out,
          "d_spells/variety/" + count,
          "d_spells",
          new Copy(
              AdvancementsCopy.spellsVarietyTitle(count),
              AdvancementsCopy.spellsVarietyDescription(count),
              "minecraft:enchanted_book"));
    }
    for (var count : new int[] {5, 20}) {
      child(
          out,
          "d_spells/foci/" + count,
          "d_spells",
          new Copy(
              AdvancementsCopy.spellsFociTitle(count),
              AdvancementsCopy.spellsFociDescription(count),
              "minecraft:blaze_rod"));
    }
    spellsCoreAndBatch2(out);
    spellsBatch3And4(out);
    spellsBatch5And1(out);
  }

  private static void spellsCoreAndBatch2(List<AdvancementDef> out) {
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

  private static void spellsBatch3And4(List<AdvancementDef> out) {
    // Spells batch 3
    spell(
        out,
        "thornskin",
        new Copy(
            AdvancementsCopy.spellsThornskinTitle(),
            AdvancementsCopy.spellsThornskinDescription(),
            "minecraft:cactus"));
    spell(
        out,
        "frostwalk",
        new Copy(
            AdvancementsCopy.spellsFrostwalkTitle(),
            AdvancementsCopy.spellsFrostwalkDescription(),
            "minecraft:packed_ice"));
    spell(
        out,
        "hex",
        new Copy(
            AdvancementsCopy.spellsHexTitle(),
            AdvancementsCopy.spellsHexDescription(),
            "minecraft:wither_rose"));
    spell(
        out,
        "mist",
        new Copy(
            AdvancementsCopy.spellsMistTitle(),
            AdvancementsCopy.spellsMistDescription(),
            "minecraft:light_gray_dye"));
    spell(
        out,
        "spores",
        new Copy(
            AdvancementsCopy.spellsSporesTitle(),
            AdvancementsCopy.spellsSporesDescription(),
            "minecraft:brown_mushroom"));
    spell(
        out,
        "pixie",
        new Copy(
            AdvancementsCopy.spellsPixieTitle(),
            AdvancementsCopy.spellsPixieDescription(),
            "minecraft:glow_berries"));
    spell(
        out,
        "skyhook",
        new Copy(
            AdvancementsCopy.spellsSkyhookTitle(),
            AdvancementsCopy.spellsSkyhookDescription(),
            "minecraft:fishing_rod"));
    spell(
        out,
        "wallcrawl",
        new Copy(
            AdvancementsCopy.spellsWallcrawlTitle(),
            AdvancementsCopy.spellsWallcrawlDescription(),
            "minecraft:cobweb"));
    spell(
        out,
        "surge",
        new Copy(
            AdvancementsCopy.spellsSurgeTitle(),
            AdvancementsCopy.spellsSurgeDescription(),
            "minecraft:trident"));
    spell(
        out,
        "staticfield",
        new Copy(
            AdvancementsCopy.spellsStaticfieldTitle(),
            AdvancementsCopy.spellsStaticfieldDescription(),
            "minecraft:copper_ingot"));
    spell(
        out,
        "hailstorm",
        new Copy(
            AdvancementsCopy.spellsHailstormTitle(),
            AdvancementsCopy.spellsHailstormDescription(),
            "minecraft:snowball"));
    spell(
        out,
        "whirlpool",
        new Copy(
            AdvancementsCopy.spellsWhirlpoolTitle(),
            AdvancementsCopy.spellsWhirlpoolDescription(),
            "minecraft:nautilus_shell"));
    spell(
        out,
        "cyclone",
        new Copy(
            AdvancementsCopy.spellsCycloneTitle(),
            AdvancementsCopy.spellsCycloneDescription(),
            "minecraft:wind_charge"));
    spell(
        out,
        "thunderstep",
        new Copy(
            AdvancementsCopy.spellsThunderstepTitle(),
            AdvancementsCopy.spellsThunderstepDescription(),
            "minecraft:echo_shard"));
    spell(
        out,
        "flamewreath",
        new Copy(
            AdvancementsCopy.spellsFlamewreathTitle(),
            AdvancementsCopy.spellsFlamewreathDescription(),
            "minecraft:fire_charge"));
    spell(
        out,
        "cauterize",
        new Copy(
            AdvancementsCopy.spellsCauterizeTitle(),
            AdvancementsCopy.spellsCauterizeDescription(),
            "minecraft:flint_and_steel"));
    spell(
        out,
        "emberwalk",
        new Copy(
            AdvancementsCopy.spellsEmberwalkTitle(),
            AdvancementsCopy.spellsEmberwalkDescription(),
            "minecraft:magma_cream"));
    spell(
        out,
        "gravitywell",
        new Copy(
            AdvancementsCopy.spellsGravitywellTitle(),
            AdvancementsCopy.spellsGravitywellDescription(),
            "minecraft:heavy_core"));
    spell(
        out,
        "displace",
        new Copy(
            AdvancementsCopy.spellsDisplaceTitle(),
            AdvancementsCopy.spellsDisplaceDescription(),
            "minecraft:ender_pearl"));
    spell(
        out,
        "bulwark",
        new Copy(
            AdvancementsCopy.spellsBulwarkTitle(),
            AdvancementsCopy.spellsBulwarkDescription(),
            "minecraft:cobblestone_wall"));
    // Spells batch 4
    spell(
        out,
        "mirrorimage",
        new Copy(
            AdvancementsCopy.spellsMirrorimageTitle(),
            AdvancementsCopy.spellsMirrorimageDescription(),
            "minecraft:glass_pane"));
    spell(
        out,
        "barkskin",
        new Copy(
            AdvancementsCopy.spellsBarkskinTitle(),
            AdvancementsCopy.spellsBarkskinDescription(),
            "minecraft:oak_log"));
    spell(
        out,
        "lifebloom",
        new Copy(
            AdvancementsCopy.spellsLifebloomTitle(),
            AdvancementsCopy.spellsLifebloomDescription(),
            "minecraft:flowering_azalea"));
    spell(
        out,
        "sentinel",
        new Copy(
            AdvancementsCopy.spellsSentinelTitle(),
            AdvancementsCopy.spellsSentinelDescription(),
            "minecraft:amethyst_cluster"));
    spell(
        out,
        "swarm",
        new Copy(
            AdvancementsCopy.spellsSwarmTitle(),
            AdvancementsCopy.spellsSwarmDescription(),
            "minecraft:honeycomb"));
    spell(
        out,
        "banish",
        new Copy(
            AdvancementsCopy.spellsBanishTitle(),
            AdvancementsCopy.spellsBanishDescription(),
            "minecraft:ender_eye"));
    spell(
        out,
        "overcharge",
        new Copy(
            AdvancementsCopy.spellsOverchargeTitle(),
            AdvancementsCopy.spellsOverchargeDescription(),
            "minecraft:lightning_rod"));
    spell(
        out,
        "repel",
        new Copy(
            AdvancementsCopy.spellsRepelTitle(),
            AdvancementsCopy.spellsRepelDescription(),
            "minecraft:shield"));
    spell(
        out,
        "shatter",
        new Copy(
            AdvancementsCopy.spellsShatterTitle(),
            AdvancementsCopy.spellsShatterDescription(),
            "minecraft:ice"));
    spell(
        out,
        "astral",
        new Copy(
            AdvancementsCopy.spellsAstralTitle(),
            AdvancementsCopy.spellsAstralDescription(),
            "minecraft:phantom_membrane"));
    spell(
        out,
        "rift",
        new Copy(
            AdvancementsCopy.spellsRiftTitle(),
            AdvancementsCopy.spellsRiftDescription(),
            "minecraft:end_portal_frame"));
    spell(
        out,
        "glacier",
        new Copy(
            AdvancementsCopy.spellsGlacierTitle(),
            AdvancementsCopy.spellsGlacierDescription(),
            "minecraft:blue_ice"));
    spell(
        out,
        "sanctuary",
        new Copy(
            AdvancementsCopy.spellsSanctuaryTitle(),
            AdvancementsCopy.spellsSanctuaryDescription(),
            "minecraft:beacon"));
    spell(
        out,
        "stormshield",
        new Copy(
            AdvancementsCopy.spellsStormshieldTitle(),
            AdvancementsCopy.spellsStormshieldDescription(),
            "minecraft:copper_bulb"));
    spell(
        out,
        "whirlwind",
        new Copy(
            AdvancementsCopy.spellsWhirlwindTitle(),
            AdvancementsCopy.spellsWhirlwindDescription(),
            "minecraft:iron_sword"));
    spell(
        out,
        "vortex",
        new Copy(
            AdvancementsCopy.spellsVortexTitle(),
            AdvancementsCopy.spellsVortexDescription(),
            "minecraft:breeze_spawn_egg"));
    spell(
        out,
        "soullink",
        new Copy(
            AdvancementsCopy.spellsSoullinkTitle(),
            AdvancementsCopy.spellsSoullinkDescription(),
            "minecraft:soul_lantern"));
    spell(
        out,
        "plague",
        new Copy(
            AdvancementsCopy.spellsPlagueTitle(),
            AdvancementsCopy.spellsPlagueDescription(),
            "minecraft:rotten_flesh"));
    spell(
        out,
        "earthguard",
        new Copy(
            AdvancementsCopy.spellsEarthguardTitle(),
            AdvancementsCopy.spellsEarthguardDescription(),
            "minecraft:iron_block"));
    spell(
        out,
        "skyfall",
        new Copy(
            AdvancementsCopy.spellsSkyfallTitle(),
            AdvancementsCopy.spellsSkyfallDescription(),
            "minecraft:elytra"));
  }

  private static void spellsBatch5And1(List<AdvancementDef> out) {
    // Spells batch 5
    spell(
        out,
        "tether",
        new Copy(
            AdvancementsCopy.spellsTetherTitle(),
            AdvancementsCopy.spellsTetherDescription(),
            "minecraft:iron_chain"));
    spell(
        out,
        "stasis",
        new Copy(
            AdvancementsCopy.spellsStasisTitle(),
            AdvancementsCopy.spellsStasisDescription(),
            "minecraft:clock"));
    spell(
        out,
        "phoenix",
        new Copy(
            AdvancementsCopy.spellsPhoenixTitle(),
            AdvancementsCopy.spellsPhoenixDescription(),
            "minecraft:ghast_tear"));
    spell(
        out,
        "meteor",
        new Copy(
            AdvancementsCopy.spellsMeteorTitle(),
            AdvancementsCopy.spellsMeteorDescription(),
            "minecraft:magma_block"));
    spell(
        out,
        "seismic",
        new Copy(
            AdvancementsCopy.spellsSeismicTitle(),
            AdvancementsCopy.spellsSeismicDescription(),
            "minecraft:cracked_stone_bricks"));
    spell(
        out,
        "tempest",
        new Copy(
            AdvancementsCopy.spellsTempestTitle(),
            AdvancementsCopy.spellsTempestDescription(),
            "minecraft:breeze_rod"));
    spell(
        out,
        "eyeofstorm",
        new Copy(
            AdvancementsCopy.spellsEyeofstormTitle(),
            AdvancementsCopy.spellsEyeofstormDescription(),
            "minecraft:heart_of_the_sea"));
    spell(
        out,
        "singularity",
        new Copy(
            AdvancementsCopy.spellsSingularityTitle(),
            AdvancementsCopy.spellsSingularityDescription(),
            "minecraft:ender_eye"));
    spell(
        out,
        "starfall",
        new Copy(
            AdvancementsCopy.spellsStarfallTitle(),
            AdvancementsCopy.spellsStarfallDescription(),
            "minecraft:nether_star"));
    spell(
        out,
        "colossus",
        new Copy(
            AdvancementsCopy.spellsColossusTitle(),
            AdvancementsCopy.spellsColossusDescription(),
            "minecraft:anvil"));
    spell(
        out,
        "maelstrom",
        new Copy(
            AdvancementsCopy.spellsMaelstromTitle(),
            AdvancementsCopy.spellsMaelstromDescription(),
            "minecraft:conduit"));
    spell(
        out,
        "timestop",
        new Copy(
            AdvancementsCopy.spellsTimestopTitle(),
            AdvancementsCopy.spellsTimestopDescription(),
            "minecraft:recovery_compass"));
    spell(
        out,
        "aegis",
        new Copy(
            AdvancementsCopy.spellsAegisTitle(),
            AdvancementsCopy.spellsAegisDescription(),
            "minecraft:shield"));
    spell(
        out,
        "inferno",
        new Copy(
            AdvancementsCopy.spellsInfernoTitle(),
            AdvancementsCopy.spellsInfernoDescription(),
            "minecraft:blaze_rod"));
    spell(
        out,
        "avalanche",
        new Copy(
            AdvancementsCopy.spellsAvalancheTitle(),
            AdvancementsCopy.spellsAvalancheDescription(),
            "minecraft:powder_snow_bucket"));
    spell(
        out,
        "yggdrasil",
        new Copy(
            AdvancementsCopy.spellsYggdrasilTitle(),
            AdvancementsCopy.spellsYggdrasilDescription(),
            "minecraft:oak_sapling"));
    spell(
        out,
        "wyrmfire",
        new Copy(
            AdvancementsCopy.spellsWyrmfireTitle(),
            AdvancementsCopy.spellsWyrmfireDescription(),
            "minecraft:dragon_breath"));
    spell(
        out,
        "exodus",
        new Copy(
            AdvancementsCopy.spellsExodusTitle(),
            AdvancementsCopy.spellsExodusDescription(),
            "minecraft:end_portal_frame"));
    spell(
        out,
        "deathmark",
        new Copy(
            AdvancementsCopy.spellsDeathmarkTitle(),
            AdvancementsCopy.spellsDeathmarkDescription(),
            "minecraft:wither_skeleton_skull"));
    spell(
        out,
        "stormlord",
        new Copy(
            AdvancementsCopy.spellsStormlordTitle(),
            AdvancementsCopy.spellsStormlordDescription(),
            "minecraft:mace"));
    // Spells batch 1
    spell(
        out,
        "spark",
        new Copy(
            AdvancementsCopy.spellsSparkTitle(),
            AdvancementsCopy.spellsSparkDescription(),
            "minecraft:redstone"));
    spell(
        out,
        "featherfall",
        new Copy(
            AdvancementsCopy.spellsFeatherfallTitle(),
            AdvancementsCopy.spellsFeatherfallDescription(),
            "minecraft:feather"));
    spell(
        out,
        "gills",
        new Copy(
            AdvancementsCopy.spellsGillsTitle(),
            AdvancementsCopy.spellsGillsDescription(),
            "minecraft:dried_kelp"));
    spell(
        out,
        "owleyes",
        new Copy(
            AdvancementsCopy.spellsOwleyesTitle(),
            AdvancementsCopy.spellsOwleyesDescription(),
            "minecraft:glow_berries"));
    spell(
        out,
        "kindle",
        new Copy(
            AdvancementsCopy.spellsKindleTitle(),
            AdvancementsCopy.spellsKindleDescription(),
            "minecraft:coal"));
    spell(
        out,
        "mend",
        new Copy(
            AdvancementsCopy.spellsMendTitle(),
            AdvancementsCopy.spellsMendDescription(),
            "minecraft:bone_meal"));
    spell(
        out,
        "gust",
        new Copy(
            AdvancementsCopy.spellsGustTitle(),
            AdvancementsCopy.spellsGustDescription(),
            "minecraft:feather"));
    spell(
        out,
        "magnet",
        new Copy(
            AdvancementsCopy.spellsMagnetTitle(),
            AdvancementsCopy.spellsMagnetDescription(),
            "minecraft:iron_nugget"));
    spell(
        out,
        "pathfinder",
        new Copy(
            AdvancementsCopy.spellsPathfinderTitle(),
            AdvancementsCopy.spellsPathfinderDescription(),
            "minecraft:lapis_lazuli"));
    spell(
        out,
        "lastrites",
        new Copy(
            AdvancementsCopy.spellsLastritesTitle(),
            AdvancementsCopy.spellsLastritesDescription(),
            "minecraft:bone"));
    spell(
        out,
        "sounding",
        new Copy(
            AdvancementsCopy.spellsSoundingTitle(),
            AdvancementsCopy.spellsSoundingDescription(),
            "minecraft:stone"));
    spell(
        out,
        "barometer",
        new Copy(
            AdvancementsCopy.spellsBarometerTitle(),
            AdvancementsCopy.spellsBarometerDescription(),
            "minecraft:copper_ingot"));
    spell(
        out,
        "tremor",
        new Copy(
            AdvancementsCopy.spellsTremorTitle(),
            AdvancementsCopy.spellsTremorDescription(),
            "minecraft:flint"));
    spell(
        out,
        "chill",
        new Copy(
            AdvancementsCopy.spellsChillTitle(),
            AdvancementsCopy.spellsChillDescription(),
            "minecraft:snowball"));
    spell(
        out,
        "stoneskin",
        new Copy(
            AdvancementsCopy.spellsStoneskinTitle(),
            AdvancementsCopy.spellsStoneskinDescription(),
            "minecraft:stone"));
    spell(
        out,
        "scaffold",
        new Copy(
            AdvancementsCopy.spellsScaffoldTitle(),
            AdvancementsCopy.spellsScaffoldDescription(),
            "minecraft:stick"));
    spell(
        out,
        "bridge",
        new Copy(
            AdvancementsCopy.spellsBridgeTitle(),
            AdvancementsCopy.spellsBridgeDescription(),
            "minecraft:oak_planks"));
    spell(
        out,
        "workbench",
        new Copy(
            AdvancementsCopy.spellsWorkbenchTitle(),
            AdvancementsCopy.spellsWorkbenchDescription(),
            "minecraft:crafting_table"));
    spell(
        out,
        "whistle",
        new Copy(
            AdvancementsCopy.spellsWhistleTitle(),
            AdvancementsCopy.spellsWhistleDescription(),
            "minecraft:bone"));
    spell(
        out,
        "dash",
        new Copy(
            AdvancementsCopy.spellsDashTitle(),
            AdvancementsCopy.spellsDashDescription(),
            "minecraft:feather"));
  }

  private static void arenaAndSearch(List<AdvancementDef> out) {
    root(
        out,
        "e_arena",
        new Copy(
            AdvancementsCopy.arenaRootTitle(),
            AdvancementsCopy.arenaRootDescription(),
            "minecraft:iron_sword"),
        "minecraft:block/polished_blackstone");
    chain(
        out,
        "e_arena",
        "e_arena/wave",
        new Lines(
            List.of("1", "10", "25", "40", "60"),
            AdvancementsCopy.arenaWaveTitles(),
            AdvancementsCopy.arenaWaveDescriptions(),
            List.of(
                "minecraft:iron_sword",
                "minecraft:diamond_sword",
                "minecraft:shield",
                "minecraft:netherite_sword",
                "minecraft:nether_star")));
    child(
        out,
        "e_arena/clear",
        "e_arena",
        new Copy(
            AdvancementsCopy.arenaClearTitle(),
            AdvancementsCopy.arenaClearDescription(),
            "minecraft:totem_of_undying"));

    root(
        out,
        "f_search",
        new Copy(
            AdvancementsCopy.searchRootTitle(),
            AdvancementsCopy.searchRootDescription(),
            "minecraft:tnt"),
        "minecraft:block/red_concrete");
    chain(
        out,
        "f_search",
        "f_search/matches",
        new Lines(
            List.of("1", "25", "100"),
            AdvancementsCopy.searchMatchesTitles(),
            AdvancementsCopy.searchMatchesDescriptions(),
            List.of(
                "minecraft:iron_sword", "minecraft:compass", "minecraft:netherite_chestplate")));
    chain(
        out,
        "f_search/matches/1",
        "f_search/wins",
        new Lines(
            List.of("1", "10", "25", "50"),
            AdvancementsCopy.searchWinsTitles(),
            AdvancementsCopy.searchWinsDescriptions(),
            List.of(
                "minecraft:gold_ingot",
                "minecraft:emerald",
                "minecraft:diamond",
                "minecraft:nether_star")));
    chain(
        out,
        "f_search",
        "f_search/kills",
        new Lines(
            List.of("1", "25", "100", "250"),
            AdvancementsCopy.searchKillsTitles(),
            AdvancementsCopy.searchKillsDescriptions(),
            List.of(
                "minecraft:arrow",
                "minecraft:iron_axe",
                "minecraft:diamond_sword",
                "minecraft:netherite_sword")));
    chain(
        out,
        "f_search",
        "f_search/assists",
        new Lines(
            List.of("10", "50"),
            AdvancementsCopy.searchAssistsTitles(),
            AdvancementsCopy.searchAssistsDescriptions(),
            List.of("minecraft:lead", "minecraft:name_tag")));
    chain(
        out,
        "f_search",
        "f_search/winstreak",
        new Lines(
            List.of("3", "5"),
            AdvancementsCopy.searchWinstreakTitles(),
            AdvancementsCopy.searchWinstreakDescriptions(),
            List.of("minecraft:firework_rocket", "minecraft:firework_star")));
    child(
        out,
        "f_search/killstreak",
        "f_search",
        new Copy(
            AdvancementsCopy.searchKillstreakTitle(),
            AdvancementsCopy.searchKillstreakDescription(),
            "minecraft:tnt"));
    child(
        out,
        "e_arena/wave/5",
        "e_arena",
        new Copy(
            AdvancementsCopy.arenaWaveFiveTitle(),
            AdvancementsCopy.arenaWaveFiveDescription(),
            "minecraft:shield"));
    child(
        out,
        "e_arena/wave/50",
        "e_arena",
        new Copy(
            AdvancementsCopy.arenaWaveFiftyTitle(),
            AdvancementsCopy.arenaWaveFiftyDescription(),
            "minecraft:diamond_sword"));
    child(
        out,
        "f_search/matches/10",
        "f_search",
        new Copy(
            AdvancementsCopy.searchMatchesTenTitle(),
            AdvancementsCopy.searchMatchesTenDescription(),
            "minecraft:compass"));
    child(
        out,
        "f_search/matches/50",
        "f_search",
        new Copy(
            AdvancementsCopy.searchMatchesFiftyTitle(),
            AdvancementsCopy.searchMatchesFiftyDescription(),
            "minecraft:iron_chestplate"));
    child(
        out,
        "f_search/assists/5",
        "f_search",
        new Copy(
            AdvancementsCopy.searchAssistsFiveTitle(),
            AdvancementsCopy.searchAssistsFiveDescription(),
            "minecraft:lead"));
    child(
        out,
        "f_search/assists/25",
        "f_search",
        new Copy(
            AdvancementsCopy.searchAssistsTwentyFiveTitle(),
            AdvancementsCopy.searchAssistsTwentyFiveDescription(),
            "minecraft:bow"));
  }

  private static void survivalAdditions(List<AdvancementDef> out) {
    for (var world : List.of("world", "frontier", "map2", "skylands")) {
      var name =
          switch (world) {
            case "world" -> AdvancementsCopy.survivalWorldNamesWorld();
            case "map2" -> AdvancementsCopy.survivalWorldNamesMap2();
            case "frontier" -> AdvancementsCopy.survivalWorldNamesFrontier();
            case "skylands" -> AdvancementsCopy.survivalWorldNamesSkylands();
            default -> throw new IllegalStateException(world);
          };
      child(
          out,
          "a_survival/worlds/" + world,
          "a_survival",
          new Copy(
              AdvancementsCopy.survivalWorldTitle(name),
              AdvancementsCopy.survivalWorldDescription(name),
              "minecraft:map"));
    }
    child(
        out,
        "a_survival/worlds/all",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalWorldsAllTitle(),
            AdvancementsCopy.survivalWorldsAllDescription(),
            "minecraft:filled_map"));
    child(
        out,
        "a_survival/creative_plot",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalCreativePlotTitle(),
            AdvancementsCopy.survivalCreativePlotDescription(),
            "minecraft:grass_block"));
    for (var count : new int[] {1, 3, 5}) {
      child(
          out,
          "a_survival/gates/" + count,
          "a_survival",
          new Copy(
              AdvancementsCopy.survivalGatesTitle(count),
              AdvancementsCopy.survivalGatesDescription(count),
              "minecraft:obsidian"));
    }
    for (var count : new int[] {1, 10, 50}) {
      child(
          out,
          "a_survival/gate_trips/" + count,
          "a_survival",
          new Copy(
              AdvancementsCopy.survivalGateTripsTitle(count),
              AdvancementsCopy.survivalGateTripsDescription(count),
              "minecraft:ender_eye"));
    }

    child(
        out,
        "a_survival/shop/open",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalShopOpenTitle(),
            AdvancementsCopy.survivalShopOpenDescription(),
            "minecraft:chest"));
    shopAdditions(out);
  }

  private static void shopAdditions(List<AdvancementDef> out) {
    for (var kind : List.of("customer", "merchant", "partners", "materials")) {
      var counts =
          switch (kind) {
            case "customer", "merchant" -> List.of(1, 10, 50);
            case "partners" -> List.of(5, 10);
            default -> List.of(5, 20);
          };
      for (var count : counts) {
        child(
            out,
            "a_survival/shop/" + kind + "/" + count,
            "a_survival",
            new Copy(
                AdvancementsCopy.survivalShopKindTitle(kind, count),
                AdvancementsCopy.survivalShopKindDescription(count, kind),
                "minecraft:emerald"));
      }
    }
    child(
        out,
        "a_survival/shop/barter",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalShopBarterTitle(),
            AdvancementsCopy.survivalShopBarterDescription(),
            "minecraft:gold_ingot"));
    child(
        out,
        "a_survival/shop/merchants/10",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalShopMerchantsTitle(),
            AdvancementsCopy.survivalShopMerchantsDescription(),
            "minecraft:emerald"));
    child(
        out,
        "a_survival/community/camp",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalCommunityCampTitle(),
            AdvancementsCopy.survivalCommunityCampDescription(),
            "minecraft:campfire"));
    child(
        out,
        "a_survival/community/charter",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalCommunityCharterTitle(),
            AdvancementsCopy.survivalCommunityCharterDescription(),
            "minecraft:bell"));
    child(
        out,
        "a_survival/community/steward",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalCommunityStewardTitle(),
            AdvancementsCopy.survivalCommunityStewardDescription(),
            "minecraft:lead"));
    mechanicAdditions(out);
  }

  private static void mechanicAdditions(List<AdvancementDef> out) {
    for (var action :
        List.of(
            "cooking_pot",
            "hidden_switch",
            "lift",
            "bridge",
            "door",
            "gate",
            "sign_copy",
            "painting",
            "moving",
            "decorator",
            "sort_container",
            "bank_deposit",
            "organizer")) {
      var description =
          switch (action) {
            case "cooking_pot" -> AdvancementsCopy.survivalMechanicsCookingPot();
            case "hidden_switch" -> AdvancementsCopy.survivalMechanicsHiddenSwitch();
            case "lift" -> AdvancementsCopy.survivalMechanicsLift();
            case "bridge" -> AdvancementsCopy.survivalMechanicsBridge();
            case "door" -> AdvancementsCopy.survivalMechanicsDoor();
            case "gate" -> AdvancementsCopy.survivalMechanicsGate();
            case "sign_copy" -> AdvancementsCopy.survivalMechanicsSignCopy();
            case "painting" -> AdvancementsCopy.survivalMechanicsPainting();
            case "moving" -> AdvancementsCopy.survivalMechanicsMoving();
            case "decorator" -> AdvancementsCopy.survivalMechanicsDecorator();
            case "sort_container" -> AdvancementsCopy.survivalMechanicsSortContainer();
            case "bank_deposit" -> AdvancementsCopy.survivalMechanicsBankDeposit();
            case "organizer" -> AdvancementsCopy.survivalMechanicsOrganizer();
            default -> throw new IllegalStateException(action);
          };
      child(
          out,
          "a_survival/mechanics/" + action,
          "a_survival",
          new Copy(
              AdvancementsCopy.survivalMechanicsTitle(action.replace('_', ' ')),
              description,
              "minecraft:redstone"));
    }
  }

  private static void gameAdditions(List<AdvancementDef> out) {
    for (var kind : List.of("arms", "defuses", "explosions")) {
      for (var count : List.of(1, 10, 50)) {
        child(
            out,
            "f_search/" + kind + "/" + count,
            "f_search",
            new Copy(
                AdvancementsCopy.searchObjectiveTitle(kind, count),
                AdvancementsCopy.searchObjectiveDescription(count, kind),
                "minecraft:tnt"));
      }
    }
    child(
        out,
        "f_search/maps",
        "f_search",
        new Copy(
            AdvancementsCopy.searchMapsTitle(),
            AdvancementsCopy.searchMapsDescription(),
            "minecraft:map"));
    child(
        out,
        "f_search/kits",
        "f_search",
        new Copy(
            AdvancementsCopy.searchKitsTitle(),
            AdvancementsCopy.searchKitsDescription(),
            "minecraft:chest"));
    child(
        out,
        "e_arena/classes",
        "e_arena",
        new Copy(
            AdvancementsCopy.arenaClassesTitle(),
            AdvancementsCopy.arenaClassesDescription(),
            "minecraft:armor_stand"));
    for (var boss :
        List.of(
            "parched_king",
            "gale_sovereign",
            "hexmaster",
            "heartwood",
            "warlord_gorrak",
            "ravager",
            "colossus",
            "warden")) {
      var name =
          switch (boss) {
            case "parched_king" -> AdvancementsCopy.arenaBossesParchedKing();
            case "gale_sovereign" -> AdvancementsCopy.arenaBossesGaleSovereign();
            case "hexmaster" -> AdvancementsCopy.arenaBossesHexmaster();
            case "heartwood" -> AdvancementsCopy.arenaBossesHeartwood();
            case "warlord_gorrak" -> AdvancementsCopy.arenaBossesWarlordGorrak();
            case "ravager" -> AdvancementsCopy.arenaBossesRavager();
            case "colossus" -> AdvancementsCopy.arenaBossesColossus();
            case "warden" -> AdvancementsCopy.arenaBossesWarden();
            default -> throw new IllegalStateException(boss);
          };
      child(
          out,
          "e_arena/boss/" + boss,
          "e_arena",
          new Copy(name, AdvancementsCopy.arenaBossDescription(name), "minecraft:netherite_sword"));
    }
    child(
        out,
        "a_survival/monsters/kills_10",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalMonstersKillsTenTitle(),
            AdvancementsCopy.survivalMonstersKillsTenDescription(),
            "minecraft:iron_sword"));
    child(
        out,
        "a_survival/monsters/kills_100",
        "a_survival/monsters/kills_10",
        new Copy(
            AdvancementsCopy.survivalMonstersKillsHundredTitle(),
            AdvancementsCopy.survivalMonstersKillsHundredDescription(),
            "minecraft:diamond_sword"));
    child(
        out,
        "a_survival/monsters/level_10",
        "a_survival",
        new Copy(
            AdvancementsCopy.survivalMonstersLevelTenTitle(),
            AdvancementsCopy.survivalMonstersLevelTenDescription(),
            "minecraft:shield"));
    child(
        out,
        "a_survival/monsters/level_25",
        "a_survival/monsters/level_10",
        new Copy(
            AdvancementsCopy.survivalMonstersLevelTwentyFiveTitle(),
            AdvancementsCopy.survivalMonstersLevelTwentyFiveDescription(),
            "minecraft:diamond"));
    child(
        out,
        "a_survival/monsters/level_50",
        "a_survival/monsters/level_25",
        new Copy(
            AdvancementsCopy.survivalMonstersLevelFiftyTitle(),
            AdvancementsCopy.survivalMonstersLevelFiftyDescription(),
            "minecraft:nether_star"));
  }

  private static void track(List<AdvancementDef> out, Series series) {
    var suffixes = new ArrayList<String>(5);
    var descriptions = new ArrayList<String>(5);
    var icons = new ArrayList<String>(5);
    for (var level = 1; level <= 5; level++) {
      suffixes.add(Integer.toString(level));
      descriptions.add(AdvancementsCopy.tracksDescription(series.name(), ROMAN[level - 1]));
      icons.add(series.icon());
    }
    chain(
        out,
        "b_tracks",
        "b_tracks/" + series.id(),
        new Lines(suffixes, series.titles(), descriptions, icons));
  }

  private static void skill(List<AdvancementDef> out, Series series) {
    var levels = new int[] {100, 250, 500, 1000};
    var suffixes = new ArrayList<String>(levels.length);
    var descriptions = new ArrayList<String>(levels.length);
    var icons = new ArrayList<String>(levels.length);
    for (var level : levels) {
      suffixes.add(Integer.toString(level));
      descriptions.add(AdvancementsCopy.skillsDescription(series.name(), level));
      icons.add(series.icon());
    }
    chain(
        out,
        "c_skills",
        "c_skills/" + series.id(),
        new Lines(suffixes, series.titles(), descriptions, icons));
  }

  private record Series(String id, String name, List<String> titles, String icon) {}

  private static void spell(List<AdvancementDef> out, String id, Copy copy) {
    child(out, "d_spells/" + id, "d_spells", copy);
  }

  private static void chain(
      List<AdvancementDef> out, String parent, String directory, Lines lines) {
    var previous = parent;
    for (var i = 0; i < lines.suffixes().size(); i++) {
      var path = directory + "/" + lines.suffixes().get(i);
      child(
          out,
          path,
          previous,
          new Copy(lines.titles().get(i), lines.descriptions().get(i), lines.icons().get(i)));
      previous = path;
    }
  }

  private static void root(List<AdvancementDef> out, String path, Copy copy, String background) {
    out.add(
        new AdvancementDef(
            path, null, copy.title(), copy.description(), copy.icon(), background, true));
  }

  private static void child(List<AdvancementDef> out, String path, String parent, Copy copy) {
    out.add(
        new AdvancementDef(
            path, parent, copy.title(), copy.description(), copy.icon(), null, false));
  }

  // No fixed count: CatalogTest matches this list to the datapack files and to every spell, skill
  // and track, so adding a spell is one spell(...) line plus its generated file.
  private static List<AdvancementDef> validate(List<AdvancementDef> defs) {
    var paths = uniquePaths(defs);
    sameTabParents(defs, paths);
    return defs;
  }

  private static Set<String> uniquePaths(List<AdvancementDef> defs) {
    Set<String> paths = new LinkedHashSet<>();
    var roots = new ArrayList<String>();
    for (var def : defs) {
      if (!paths.add(def.path())) {
        throw new IllegalStateException("duplicate advancement " + def.path());
      }
      if (def.root()) {
        roots.add(def.path());
      }
    }
    if (!roots.equals(
        List.of("a_survival", "b_tracks", "c_skills", "d_spells", "e_arena", "f_search"))) {
      throw new IllegalStateException("tab roots: " + roots);
    }
    return paths;
  }

  private static void sameTabParents(List<AdvancementDef> defs, Set<String> paths) {
    for (var def : defs) {
      if (def.root()) {
        continue;
      }
      var parent = def.parent();
      if (parent == null || !paths.contains(parent)) {
        throw new IllegalStateException(def.path() + " parents a missing advancement");
      }
      var parentTab = parent.contains("/") ? parent.substring(0, parent.indexOf('/')) : parent;
      if (!def.tab().equals(parentTab)) {
        throw new IllegalStateException(def.path() + " parents another tab");
      }
    }
  }

  /** Parallel text for one chain. The lists are the same length, in chain order. */
  private record Lines(
      List<String> suffixes, List<String> titles, List<String> descriptions, List<String> icons) {}

  /** The literal title, description, and vanilla item icon of one advancement. */
  private record Copy(String title, String description, String icon) {}
}
