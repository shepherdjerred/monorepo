package com.shepherdjerred.thestorm.advancements.domain;

import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Copy;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.spell;

import java.util.List;

/** Ordered advancement definitions for spellbatchfiveone copy. */
final class SpellBatchFiveOneCatalogParts {
  private SpellBatchFiveOneCatalogParts() {}

  static void spellsBatch5And1Part1(List<AdvancementDef> out) {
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
  }

  static void spellsBatch5And1Part2(List<AdvancementDef> out) {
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
  }

  static void spellsBatch5And1Part3(List<AdvancementDef> out) {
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
  }

  static void spellsBatch5And1Part4(List<AdvancementDef> out) {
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
    spell(
        out,
        "snowglobe",
        new Copy(
            AdvancementsCopy.spellsSnowglobeTitle(),
            AdvancementsCopy.spellsSnowglobeDescription(),
            "minecraft:snowball"));
    spell(
        out,
        "hearthglow",
        new Copy(
            AdvancementsCopy.spellsHearthglowTitle(),
            AdvancementsCopy.spellsHearthglowDescription(),
            "minecraft:lantern"));
  }
}
