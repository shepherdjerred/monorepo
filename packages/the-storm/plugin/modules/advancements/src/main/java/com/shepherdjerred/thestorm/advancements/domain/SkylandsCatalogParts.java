package com.shepherdjerred.thestorm.advancements.domain;

import static com.shepherdjerred.thestorm.advancements.domain.Catalog.child;

import com.shepherdjerred.thestorm.advancements.domain.Catalog.Copy;
import java.util.List;

/** What there is to achieve in Skylands. */
final class SkylandsCatalogParts {
  private static final String VISIT = "a_survival/worlds/skylands";

  private SkylandsCatalogParts() {}

  static void skylands(List<AdvancementDef> out) {
    child(
        out,
        SkylandsMilestones.ENTRY,
        "a_survival",
        new Copy(
            AdvancementsCopy.skylandsEntryTitle(),
            AdvancementsCopy.skylandsEntryDescription(),
            "minecraft:nether_star"));
    child(
        out,
        SkylandsMilestones.LANDMARK,
        VISIT,
        new Copy(
            AdvancementsCopy.skylandsLandmarkTitle(),
            AdvancementsCopy.skylandsLandmarkDescription(),
            "minecraft:spyglass"));
    child(
        out,
        SkylandsMilestones.LANDMARKS,
        SkylandsMilestones.LANDMARK,
        new Copy(
            AdvancementsCopy.skylandsLandmarksTitle(),
            AdvancementsCopy.skylandsLandmarksDescription(),
            "minecraft:recovery_compass"));
    var parent = VISIT;
    for (var count : SkylandsMilestones.PLACES) {
      var path = SkylandsMilestones.places(count);
      child(
          out,
          path,
          parent,
          new Copy(
              AdvancementsCopy.skylandsPlacesTitle(count),
              AdvancementsCopy.skylandsPlacesDescription(count),
              "minecraft:compass"));
      parent = path;
    }
  }
}
