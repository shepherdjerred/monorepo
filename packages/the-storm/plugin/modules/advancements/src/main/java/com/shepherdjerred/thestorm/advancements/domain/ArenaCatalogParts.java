package com.shepherdjerred.thestorm.advancements.domain;

import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Copy;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.Lines;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.chain;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.child;
import static com.shepherdjerred.thestorm.advancements.domain.Catalog.root;

import java.util.List;

/** Ordered advancement definitions for arena copy. */
final class ArenaCatalogParts {
  private ArenaCatalogParts() {}

  static void arenaAndSearchPart1(List<AdvancementDef> out) {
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
  }

  static void arenaAndSearchPart2(List<AdvancementDef> out) {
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

  static void gameAdditionsPart1(List<AdvancementDef> out) {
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
  }

  static void gameAdditionsPart2(List<AdvancementDef> out) {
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
}
