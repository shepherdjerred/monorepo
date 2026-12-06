package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusPct;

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
            "Double Drops",
            "Chance to yield an extra natural drop from mined ores and stone."),
        lv -> pct(SkillPerks.extraDropChance(lv), "extra drop chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "mining_blast_mining",
            "Blast Mining",
            "Increases ore recovery from TNT explosions while mining."),
        lv -> plusPct(SkillPerks.extraDropChance(lv), "blast ore yield"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "mining_deep_vein",
            "Deep Vein Mastery",
            "Grants bonus XP and rare gem luck when mining below Y=0."),
        lv -> plusPct(lv / 5000.0, "deep ore bonus"));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_prospecting", "Prospector", "Boosts extra drop chance on precious ores."),
        lv -> plusPct(0.05 + lv / 10_000.0, "ore drop chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_tunneling",
            "Tunneler",
            "Grants periodic Haste while mining stone and deepslate."),
        lv -> String.format("Haste I (%ds)", 3 + lv / 200));
    reg.spec1(
        s,
        new PerkMeta(
            "mining_spec1_quarry",
            "Quarryman",
            "Increases XP and drops from stone, terracotta, and basalt."),
        lv -> plusPct(0.10 + lv / 5000.0, "quarry yield"));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_autosmelt",
            "Thermal Pick",
            "Chance to automatically smelt raw ore drops as you mine."),
        lv -> pct(SkillPerks.autoSmeltChance(lv), "auto-smelt chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_delicate",
            "Delicate Extraction",
            "Chance to recover bonus gems and crystalline drops."),
        lv -> pct(0.04 + lv / 10_000.0, "bonus gem chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "mining_spec2_seismic",
            "Seismic Resonance",
            "Extends vein pulse reach and amplifies blast quarry yield."),
        lv -> String.format("+%d vein blocks", 2 + lv / 250));
  }

  private static void registerWoodcutting(PerkRegistrar reg) {
    var s = Skill.WOODCUTTING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "woodcutting_double_drops",
            "Double Timber",
            "Chance to yield an extra log when chopping natural trees."),
        lv -> pct(SkillPerks.extraDropChance(lv), "extra log chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "woodcutting_leaf_blower",
            "Leaf Blower",
            "Instantly clears leaves struck with an axe."),
        lv -> "Instant leaf clearing");
    reg.constant(
        s,
        400,
        new PerkMeta(
            "woodcutting_forest_steward",
            "Forest Steward",
            "Automatically replants matching saplings when felling trees."),
        lv -> pct(0.25 + lv / 2000.0, "auto-replant chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_sawyer", "Sawyer", "Increases bonus log drops from all wood types."),
        lv -> plusPct(0.05 + lv / 10_000.0, "log drop chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_arborist",
            "Arborist",
            "Increases apple, sapling, and stick drops from foliage."),
        lv -> plusPct(0.15 + lv / 4000.0, "foliage bonus"));
    reg.spec1(
        s,
        new PerkMeta(
            "woodcutting_spec1_feller",
            "Swift Feller",
            "Grants brief Haste after chopping natural logs."),
        lv -> String.format("Haste I (%ds)", 3 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_heartwood",
            "Heartwood",
            "Chance for triple log drops from mature trunks."),
        lv -> pct(0.05 + lv / 10_000.0, "triple drop chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_charcoal",
            "Kiln Axe",
            "Chance to drop ready-made charcoal from chopped logs."),
        lv -> pct(SkillPerks.autoSmeltChance(lv), "charcoal chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "woodcutting_spec2_canopy",
            "Canopy Striker",
            "Expands Tree Feller reach across dense canopies."),
        lv -> String.format("+%d tree blocks", 8 + lv / 100));
  }

  private static void registerExcavation(PerkRegistrar reg) {
    var s = Skill.EXCAVATION;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "excavation_treasure_hunter",
            "Treasure Hunter",
            "Uncover buried materials, books, and relics while digging."),
        lv -> pct(0.02 + lv / 12_500.0, "treasure chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "excavation_double_drops",
            "Rich Soil",
            "Chance to yield extra clay, sand, gravel, and soil."),
        lv -> pct(SkillPerks.extraDropChance(lv), "extra drop chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "excavation_relic_sense",
            "Relic Sense",
            "Improves odds of rolling rare scrolls and Storm Shards."),
        lv -> plusPct(lv / 5000.0, "rare relic weight"));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_prospector",
            "Placer Miner",
            "Increases material treasure discovery from sand and gravel."),
        lv -> plusPct(0.06 + lv / 10_000.0, "material treasure"));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_archaeologist",
            "Archaeologist",
            "Boosts enchanted book and spell scroll discovery."),
        lv -> plusPct(0.08 + lv / 8000.0, "scroll & book weight"));
    reg.spec1(
        s,
        new PerkMeta(
            "excavation_spec1_dredger", "Dredger", "Grants extra clay, mud, and soul sand yields."),
        lv -> plusPct(0.10 + lv / 5000.0, "dredge yield"));
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_storm_seeker",
            "Storm Seeker",
            "Significantly boosts Storm Shard discovery while digging."),
        lv -> plusPct(0.15 + lv / 4000.0, "Storm Shard weight"));
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_giga_yield",
            "Earthshaker",
            "Doubles treasure rolls while an Excavation active is running."),
        lv -> "2.0x active treasure rolls");
    reg.spec2(
        s,
        new PerkMeta(
            "excavation_spec2_sifter",
            "Master Sifter",
            "Chance to trigger a second treasure roll on rare blocks."),
        lv -> pct(0.08 + lv / 8000.0, "bonus roll chance"));
  }

  private static void registerHerbalism(PerkRegistrar reg) {
    var s = Skill.HERBALISM;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "herbalism_green_thumb",
            "Green Thumb",
            "Automatically replants harvested crops at stage 0."),
        lv -> pct(0.20 + lv / 1250.0, "replant chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "herbalism_double_drops",
            "Bountiful Harvest",
            "Chance to yield extra crops, berries, and herbs."),
        lv -> pct(SkillPerks.extraDropChance(lv), "extra crop chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "herbalism_shroom_thumb",
            "Shroom Thumb",
            "Bonus yield from mushrooms, nether wart, and chorus flora."),
        lv -> plusPct(lv / 4000.0, "rare flora yield"));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_agronomist", "Agronomist", "Replanted crops start partially grown."),
        lv -> String.format("+%d growth stage", 1 + lv / 500));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_botanist",
            "Botanist",
            "Increases drops from flowers, vines, and nether wart."),
        lv -> plusPct(0.10 + lv / 5000.0, "botanical yield"));
    reg.spec1(
        s,
        new PerkMeta(
            "herbalism_spec1_forager",
            "Forager",
            "Harvested produce restores extra hunger and saturation."),
        lv -> PerkRegistrar.plusVal(SkillPerks.cookingSaturationBonus(lv) * 0.5, "saturation"));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_verdant_aura",
            "Verdant Aura",
            "Chance to bone-meal nearby crops on harvest."),
        lv -> pct(0.08 + lv / 8000.0, "growth pulse chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_golden_crop",
            "Golden Harvest",
            "Chance to harvest golden carrots, melons, or apples."),
        lv -> pct(0.03 + lv / 15_000.0, "golden crop chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "herbalism_spec2_blossom",
            "Perennial Bloom",
            "Chance for triple drops from fully mature crops."),
        lv -> pct(0.06 + lv / 10_000.0, "triple drop chance"));
  }

  private static void registerFishing(PerkRegistrar reg) {
    var s = Skill.FISHING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "fishing_treasure_hunter",
            "Treasure Hunter",
            "Reel in sunken materials and bonus treasure from open water."),
        lv -> pct(0.05 + lv / 5000.0, "treasure chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "fishing_magic_hunter",
            "Magic Hunter",
            "Unlocks enchanted books and spell scrolls on the fishing table."),
        lv -> plusPct(lv / 5000.0, "magic loot chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "fishing_master_angler",
            "Master Angler",
            "Reduces wait time between bites, especially in rain."),
        lv -> plusPct(lv / 4000.0, "bite speed"));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_trawler", "Trawler", "Chance to reel in double fish and ocean catches."),
        lv -> pct(SkillPerks.extraDropChance(lv), "double catch chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_salvager",
            "Sunken Salvager",
            "Raises enchanted book and material treasure weight."),
        lv -> plusPct(0.10 + lv / 5000.0, "treasure weight"));
    reg.spec1(
        s,
        new PerkMeta(
            "fishing_spec1_quick_cast",
            "Quick Cast",
            "Further accelerates fishing bobber bite times."),
        lv -> plusPct(0.12 + lv / 5000.0, "bite speed"));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_storm_angler",
            "Storm Angler",
            "Boosts Storm Shard and spell scroll catches during storms."),
        lv -> plusPct(0.15 + lv / 4000.0, "storm treasure"));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_deep_sea",
            "Deep Sea",
            "Extra XP and rare loot when fishing in ocean biomes."),
        lv -> plusPct(0.15 + lv / 5000.0, "ocean bonus"));
    reg.spec2(
        s,
        new PerkMeta(
            "fishing_spec2_leviathan",
            "Leviathan Hook",
            "Chance to haul a double treasure roll on rare bites."),
        lv -> pct(0.08 + lv / 8000.0, "double treasure chance"));
  }
}
