package com.shepherdjerred.thestorm.landmarks.adapter.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/** The buildings in the shipped world have every spot that their events use. */
final class ShippedSpotsTest {
  private final LandmarkFiles files =
      LandmarkFiles.load(Path.of("../../../server/owned/plugins/TheStorm"));
  private final Map<String, Map<String, Integer>> sites = new TreeMap<>();

  ShippedSpotsTest() {
    var isles =
        Isles.read(
            1731,
            IslesResources.text(IslesResources.PLAN),
            IslesResources.text(IslesResources.PIECES));
    for (var mark : SkylandsSpots.of(isles).marks()) {
      sites.computeIfAbsent(mark.place(), _ -> new TreeMap<>()).merge(mark.name(), 1, Integer::sum);
    }
  }

  @Test
  void everySiteHasTheSpotsOfItsEvent() {
    for (var landmark : files.landmarks()) {
      var mine = sites.keySet().stream().filter(landmark::covers).toList();
      assertThat(mine).as(landmark.kind()).hasSizeGreaterThan(1);
      for (var site : mine) {
        assertThat(sites.get(site)).as(site).containsKeys(landmark.spots().toArray(String[]::new));
        assertThat(sites.get(site)).as(site).containsEntry(landmark.start().spot(), 1);
        assertThat(sites.get(site)).as(site).containsEntry("vault", 1);
      }
    }
  }

  /** A container of a kind that loot.json does not know would stay empty for everybody. */
  @Test
  void everyChestAndBarrelHasALootTable() {
    var loot = files.loot();
    var missing = new TreeSet<String>();
    sites.forEach((site, spots) -> {
      var slug = site.substring(0, site.lastIndexOf('-'));
      var tables = loot.containers().getOrDefault(slug, Map.of());
      for (var kind : List.of("chest", "barrel")) {
        if (spots.containsKey(kind) && !tables.containsKey(kind)) missing.add(slug + " " + kind);
      }
    });
    assertThat(missing).isEmpty();
  }
}
