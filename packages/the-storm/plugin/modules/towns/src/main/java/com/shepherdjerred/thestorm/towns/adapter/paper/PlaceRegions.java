package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAllowance;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAreas;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.region.RegionSpawns;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * The regions that protect Skylands: its landmarks, its places and its main road, each with a
 * margin. Small finds have none, so players may take them apart.
 *
 * @param regions most important first, which is who wins where margins overlap
 */
record PlaceRegions(List<AdminRegion> regions) {

  /** How many blocks around a building are protected with it, on every side. */
  static final int MARGIN = 8;

  /** What anyone may do in a place, besides fighting. */
  private static final List<RegionAllowance> GUESTS =
      List.of(
          new RegionAllowance(
              Action.INTERACT,
              Set.of(
                  Subject.DOOR,
                  Subject.TRAPDOOR,
                  Subject.FENCE_GATE,
                  Subject.BUTTON,
                  Subject.LEVER,
                  Subject.PRESSURE_PLATE,
                  Subject.TRIPWIRE,
                  Subject.BELL,
                  Subject.BED)),
          // Vaults count as containers.
          new RegionAllowance(Action.OPEN_CONTAINER, Set.of(Subject.CONTAINER)),
          new RegionAllowance(
              Action.INTERACT_ENTITY, Set.of(Subject.VILLAGER, Subject.VEHICLE, Subject.ANIMAL)),
          new RegionAllowance(
              Action.TELEPORT_INTO,
              Set.of(Subject.LOCATION, Subject.ENDER_PEARL, Subject.CHORUS_FRUIT)),
          new RegionAllowance(Action.SET_HOME, Set.of(Subject.LOCATION)));

  private static final List<RegionAllowance> VISITORS = visitors();

  PlaceRegions {
    regions = List.copyOf(regions);
  }

  private static List<RegionAllowance> visitors() {
    var allow = new ArrayList<>(GUESTS);
    // As in the wilderness around it: both players must still have their own PvP on.
    allow.add(new RegionAllowance(Action.ATTACK_PLAYER, Set.of(Subject.PLAYER)));
    return List.copyOf(allow);
  }

  /** The regions of the running Skylands, or none while it publishes no places. */
  static PlaceRegions find(Services services) {
    return services
        .find(SkylandsPlaces.class)
        .map(places -> of(services.require(SkylandsWorld.class).name(), places))
        .orElseGet(() -> new PlaceRegions(List.of()));
  }

  static PlaceRegions of(String world, SkylandsPlaces places) {
    var regions = new ArrayList<AdminRegion>();
    for (var weight : List.of(Weight.LANDMARK, Weight.PLACE)) {
      for (var place : places.places()) {
        if (place.extent().weight() == weight) {
          regions.add(
              region("sky-" + place.id(), place.name(), boxes(world, place.extent().areas())));
        }
      }
    }
    if (!places.road().isEmpty()) {
      regions.add(region("sky-road", TownsCopy.denialSkylandsRoad(), boxes(world, places.road())));
    }
    return new PlaceRegions(regions);
  }

  private static AdminRegion region(String id, String name, List<Cuboid> boxes) {
    return new AdminRegion(
        id,
        name,
        new RegionAreas(List.of(), boxes),
        VISITORS,
        RegionSpawns.unlimited(),
        RegionProfile.PLACE);
  }

  private static List<Cuboid> boxes(String world, List<Area> areas) {
    return areas.stream()
        .map(area ->
            new Cuboid(
                world,
                new BlockCorner(
                    area.low().x() - MARGIN, area.low().y() - MARGIN, area.low().z() - MARGIN),
                new BlockCorner(
                    area.high().x() + MARGIN, area.high().y() + MARGIN, area.high().z() + MARGIN)))
        .toList();
  }

  /**
   * {@code arrival}, or, when it lies in a place, the same area with the place's doors, chests and
   * beds open to everyone. It stays safe: no fighting and no monsters.
   */
  AdminRegion welcome(AdminRegion arrival, BlockCorner spawn) {
    var world = arrival.areas().all().getFirst().world();
    var inPlace =
        regions.stream()
            .flatMap(region -> region.areas().all().stream())
            .anyMatch(area -> area.contains(world, spawn.x(), spawn.y(), spawn.z()));
    return inPlace
        ? new AdminRegion(
            arrival.id(),
            arrival.name(),
            arrival.areas(),
            GUESTS,
            arrival.mobSpawns(),
            RegionProfile.HAVEN)
        : arrival;
  }
}
