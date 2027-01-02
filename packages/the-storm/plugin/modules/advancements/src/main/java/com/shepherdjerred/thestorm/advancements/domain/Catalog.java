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

  /** Worlds with a visit advancement. Everyone starts at Spawn, so arriving there earns nothing. */
  public static final List<String> WORLDS = List.of("frontier", "map2", "skylands");

  /** The worlds "Explorer" asks for. Skylands is not one, because entry to it is earned. */
  public static final List<String> OPEN_WORLDS = List.of("frontier", "map2");

  /**
   * What the advancements that stay out of sight until Skylands opens start with. A client never
   * hears of a hidden advancement before it is earned.
   */
  static final String HIDDEN = "a_survival/skylands/";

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
    SkylandsCatalogParts.skylands(out);
    return out;
  }

  private static void survivalRoot(List<AdvancementDef> out) {
    SurvivalCatalogParts.survivalRootPart1(out);
    SurvivalCatalogParts.survivalRootPart2(out);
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
    SurvivalCatalogParts.skillsPart1(out);
    SurvivalCatalogParts.skillsPart2(out);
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
    SpellCoreCatalogParts.spellsCoreAndBatch2Part1(out);
    SpellCoreCatalogParts.spellsCoreAndBatch2Part2(out);
    SpellCoreCatalogParts.spellsCoreAndBatch2Part3(out);
    SpellCoreCatalogParts.spellsCoreAndBatch2Part4(out);
    SpellCoreCatalogParts.spellsCoreAndBatch2Part5(out);
  }

  private static void spellsBatch3And4(List<AdvancementDef> out) {
    SpellBatchThreeFourCatalogParts.spellsBatch3And4Part1(out);
    SpellBatchThreeFourCatalogParts.spellsBatch3And4Part2(out);
    SpellBatchThreeFourCatalogParts.spellsBatch3And4Part3(out);
    SpellBatchThreeFourCatalogParts.spellsBatch3And4Part4(out);
  }

  private static void spellsBatch5And1(List<AdvancementDef> out) {
    SpellBatchFiveOneCatalogParts.spellsBatch5And1Part1(out);
    SpellBatchFiveOneCatalogParts.spellsBatch5And1Part2(out);
    SpellBatchFiveOneCatalogParts.spellsBatch5And1Part3(out);
    SpellBatchFiveOneCatalogParts.spellsBatch5And1Part4(out);
  }

  private static void arenaAndSearch(List<AdvancementDef> out) {
    ArenaCatalogParts.arenaAndSearchPart1(out);
    ArenaCatalogParts.arenaAndSearchPart2(out);
  }

  private static void survivalAdditions(List<AdvancementDef> out) {
    for (var world : WORLDS) {
      var name =
          switch (world) {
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
    ArenaCatalogParts.gameAdditionsPart1(out);
    ArenaCatalogParts.gameAdditionsPart2(out);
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

  static void skill(List<AdvancementDef> out, Series series) {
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

  record Series(String id, String name, List<String> titles, String icon) {}

  static void spell(List<AdvancementDef> out, String id, Copy copy) {
    child(out, "d_spells/" + id, "d_spells", copy);
  }

  static void chain(List<AdvancementDef> out, String parent, String directory, Lines lines) {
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

  static void root(List<AdvancementDef> out, String path, Copy copy, String background) {
    out.add(
        new AdvancementDef(
            path, null, copy.title(), copy.description(), copy.icon(), background, true));
  }

  static void child(List<AdvancementDef> out, String path, String parent, Copy copy) {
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
  record Lines(
      List<String> suffixes, List<String> titles, List<String> descriptions, List<String> icons) {}

  /** The literal title, description, and vanilla item icon of one advancement. */
  record Copy(String title, String description, String icon) {}
}
