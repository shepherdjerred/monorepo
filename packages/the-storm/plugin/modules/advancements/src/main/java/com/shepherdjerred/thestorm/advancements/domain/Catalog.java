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
            "engineer",
            AdvancementsCopy.tracksEngineerName(),
            AdvancementsCopy.tracksEngineerTitles(),
            "minecraft:piston"));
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
    return out;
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

  private static List<AdvancementDef> validate(List<AdvancementDef> defs) {
    if (defs.size() != 148) {
      throw new IllegalStateException("expected 148 advancements, found " + defs.size());
    }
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
