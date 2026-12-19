package com.shepherdjerred.thestorm.advancements.domain;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Quest journal milestones and their saved-state requirements. */
public final class QuestMilestones {
  private static final List<String> FINALES =
      List.of(
          "the-shared-harvest",
          "the-open-inspection",
          "the-open-archive",
          "the-line-handover",
          "the-memorial-promise",
          "the-fair-exchange",
          "a-river-welcome",
          "the-watch-handover");
  private static final Map<String, Set<String>> REGIONS =
      Map.of(
          "spawn",
              Set.of("town-harvest", "smiths-stock", "copper-roof", "builders-plank", "daily-loaf"),
          "sewers",
              Set.of("tunnel-remnant", "webbed-eye", "buried-signal", "dark-ink", "drainage-slime"),
          "library",
              Set.of(
                  "blank-leaf",
                  "salvaged-volume",
                  "blue-pigment",
                  "crystal-fragment",
                  "sealed-text"),
          "wilds", Set.of("new-root", "wild-honey", "sea-shard", "first-snow", "deep-echo"));

  private QuestMilestones() {}

  /** An advancement definition shared by the catalog and datapack. */
  public record Definition(String id, String title, String description, String icon) {}

  public static List<Definition> definitions() {
    var out = new ArrayList<Definition>();
    for (var count : new int[] {1, 5, 10, 20}) {
      out.add(
          new Definition(
              "notes_" + count,
              AdvancementsCopy.survivalJournalNotesTitle(count),
              AdvancementsCopy.survivalJournalNotesDescription(count),
              "minecraft:paper"));
    }
    for (var region : List.of("spawn", "sewers", "library", "wilds")) {
      out.add(
          new Definition(
              "notes_" + region,
              AdvancementsCopy.survivalJournalNotesRegionTitle(region),
              AdvancementsCopy.survivalJournalNotesRegionDescription(region),
              "minecraft:book"));
    }
    for (var kind : List.of("daily", "weekly")) {
      var counts = kind.equals("daily") ? new int[] {1, 10, 50} : new int[] {1, 5, 20};
      for (var count : counts) {
        out.add(
            new Definition(
                kind + "_" + count,
                AdvancementsCopy.survivalJournalRepeatableTitle(kind, count),
                AdvancementsCopy.survivalJournalRepeatableDescription(count, kind),
                "minecraft:writable_book"));
      }
    }
    for (var id : FINALES) {
      var name = name(id);
      out.add(
          new Definition(
              id,
              name,
              AdvancementsCopy.survivalJournalCompleteDescription(name),
              "minecraft:written_book"));
    }
    for (var id : List.of("the-south-mines", "ready-for-battle", "the-gate-ledger")) {
      var name = name(id);
      out.add(
          new Definition(
              id,
              name,
              AdvancementsCopy.survivalJournalCompleteDescription(name),
              "minecraft:written_book"));
    }
    out.add(
        new Definition(
            "all_finales",
            AdvancementsCopy.survivalJournalAllFinalesTitle(),
            AdvancementsCopy.survivalJournalAllFinalesDescription(),
            "minecraft:knowledge_book"));
    return List.copyOf(out);
  }

  private static String name(String id) {
    var result = new StringBuilder();
    var capitalize = true;
    for (int i = 0; i < id.length(); i++) {
      var c = id.charAt(i);
      if (c == '-') {
        result.append(' ');
        capitalize = true;
      } else {
        result.append(capitalize ? Character.toUpperCase(c) : c);
        capitalize = false;
      }
    }
    return result.toString();
  }

  public static List<String> earned(Map<String, Integer> completions, Set<String> discoveries) {
    var out = new ArrayList<String>();
    discoveryMilestones(discoveries, out);
    repeatableMilestones(completions, out);
    for (var def : definitions()) if (completions.containsKey(def.id())) out.add(path(def.id()));
    if (completions.keySet().containsAll(FINALES)) out.add(path("all_finales"));
    return List.copyOf(out);
  }

  private static void discoveryMilestones(Set<String> discoveries, List<String> out) {
    for (var count : new int[] {1, 5, 10, 20})
      if (discoveries.size() >= count) out.add(path("notes_" + count));
    REGIONS.forEach((region, ids) -> {
      if (discoveries.containsAll(ids)) out.add(path("notes_" + region));
    });
  }

  private static void repeatableMilestones(Map<String, Integer> completions, List<String> out) {
    for (var kind : List.of("daily", "weekly")) {
      var slots =
          kind.equals("daily") ? Set.of("daily-1", "daily-2", "daily-3") : Set.of("weekly-1");
      var total =
          completions.entrySet().stream()
              .filter(e -> slots.contains(e.getKey()))
              .mapToInt(Map.Entry::getValue)
              .sum();
      var counts = kind.equals("daily") ? new int[] {1, 10, 50} : new int[] {1, 5, 20};
      for (var count : counts) if (total >= count) out.add(path(kind + "_" + count));
    }
  }

  private static String path(String id) {
    return "a_survival/journal/" + id;
  }
}
