package com.shepherdjerred.thestorm.landmarks.adapter.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import com.shepherdjerred.thestorm.landmarks.domain.step.Guards;
import com.shepherdjerred.thestorm.landmarks.domain.step.Halls;
import com.shepherdjerred.thestorm.landmarks.domain.step.Reach;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import com.shepherdjerred.thestorm.landmarks.domain.step.Step;
import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.nio.file.Path;
import java.util.ArrayList;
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
  private final Map<String, Map<String, List<Spot>>> spots = new TreeMap<>();

  ShippedSpotsTest() {
    var isles =
        Isles.read(
            1731,
            IslesResources.text(IslesResources.PLAN),
            IslesResources.text(IslesResources.PIECES));
    for (var mark : SkylandsSpots.of(isles).marks()) {
      sites.computeIfAbsent(mark.place(), _ -> new TreeMap<>()).merge(mark.name(), 1, Integer::sum);
      spots
          .computeIfAbsent(mark.place(), _ -> new TreeMap<>())
          .computeIfAbsent(mark.name(), _ -> new ArrayList<>())
          .add(new Spot(mark.at().x() + 0.5, mark.at().y(), mark.at().z() + 0.5));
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

  /** Guards follow players between the rooms, but never up to the door. */
  @Test
  void everyLibraryHasItsPuzzlesAndKeepsItsGuardsInside() {
    var rooms = step("sunken-library", Rooms.class);
    for (var site : spots.keySet()) {
      if (!site.startsWith("sunken-library-")) continue;
      var middles = rooms.tasks().stream().flatMap(task -> at(site, task.spot()).stream()).toList();
      assertThat(middles).as(site).hasSizeBetween(2, 3);
      for (var middle : middles) {
        assertThat(near(rooms.reach(), middle, at(site, Rooms.MARK))).as(site).isEqualTo(4);
        assertThat(near(rooms.reach(), middle, at(site, Guards.SPOT))).as(site).isEqualTo(3);
        assertThat(near(rooms.reach(), middle, at(site, "door"))).as(site).isZero();
        assertThat(near(rooms.reach(), middle, at(site, "start"))).as(site).isZero();
      }
    }
  }

  @Test
  void everyHallOfTheKeepHasItsGarrisonAndItsGate() {
    var halls = step("inverted-keep", Halls.class);
    var boss = step("inverted-keep", Boss.class);
    for (var site : spots.keySet()) {
      if (!site.startsWith("inverted-keep-")) continue;
      var middles = at(site, "hall");
      assertThat(middles).as(site).hasSize(3);
      for (var middle : middles) {
        assertThat(near(halls.reach(), middle, at(site, Guards.SPOT))).as(site).isEqualTo(4);
        assertThat(near(halls.reach(), middle, at(site, Halls.GATE))).as(site).isEqualTo(2);
        assertThat(near(halls.reach(), middle, at(site, "throne"))).as(site).isZero();
      }
      var throne = at(site, "throne").getFirst();
      assertThat(at(site, "add")).as(site).hasSize(4);
      assertThat(at(site, "add")).as(site).allMatch(add -> boss.ground().holds(throne, add));
    }
  }

  /** The way up ends above everything that falls, and the chest has room for the fight. */
  @Test
  void everyTitanHasAClimbAndAHeartWithShelter() {
    var climb = step("frozen-titan", Climb.class);
    var boss = step("frozen-titan", Boss.class);
    for (var site : spots.keySet()) {
      if (!site.startsWith("frozen-titan-")) continue;
      var rest = at(site, climb.goal().spot()).getFirst();
      assertThat(at(site, Climb.STRIKE)).as(site).hasSizeGreaterThan(10);
      assertThat(at(site, Climb.STRIKE)).as(site).allMatch(strike -> strike.y() < rest.y());
      var heart = at(site, "heart").getFirst();
      assertThat(boss.ground().holds(heart, rest)).as(site).isFalse();
      for (var name : List.of("ember", "add")) {
        assertThat(at(site, name)).as(site).hasSize(3);
        assertThat(at(site, name)).as(site).allMatch(spot -> boss.ground().holds(heart, spot));
      }
    }
  }

  @Test
  void everyObservatoryHasItsDialsAndGuardsOnOnePlatform() {
    var dials = step("clockwork-observatory", Dials.class);
    for (var site : spots.keySet()) {
      if (!site.startsWith("clockwork-observatory-")) continue;
      var middle = at(site, Dials.MIDDLE).getFirst();
      for (var name : Dials.DIALS) assertThat(at(site, name)).as("%s %s", site, name).hasSize(1);
      assertThat(near(dials.reach(), middle, at(site, Guards.SPOT))).as(site).isEqualTo(3);
      assertThat(near(dials.reach(), middle, at(site, "start"))).as(site).isZero();
    }
  }

  private static long near(Reach reach, Spot middle, List<Spot> spots) {
    return spots.stream().filter(spot -> reach.holds(middle, spot)).count();
  }

  private <T extends Step> T step(String kind, Class<T> type) {
    return files.landmarks().stream()
        .filter(landmark -> landmark.kind().equals(kind))
        .flatMap(landmark -> landmark.steps().stream())
        .filter(type::isInstance)
        .map(type::cast)
        .findFirst()
        .orElseThrow();
  }

  private List<Spot> at(String site, String name) {
    return spots.getOrDefault(site, Map.of()).getOrDefault(name, List.of());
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
