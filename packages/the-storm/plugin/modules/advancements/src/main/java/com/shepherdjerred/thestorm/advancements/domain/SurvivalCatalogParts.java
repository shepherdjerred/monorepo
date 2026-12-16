package com.shepherdjerred.thestorm.advancements.domain;

import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Copy;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Lines;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Series;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.chain;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.child;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.root;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.skill;

import java.util.List;

/** Ordered advancement definitions for survival copy. */
final class SurvivalCatalogParts {
  private SurvivalCatalogParts() {}

  static void survivalRootPart1(List<AdvancementDef> out) {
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
  }

  static void survivalRootPart2(List<AdvancementDef> out) {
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

  static void skillsPart1(List<AdvancementDef> out) {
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
  }

  static void skillsPart2(List<AdvancementDef> out) {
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
}
