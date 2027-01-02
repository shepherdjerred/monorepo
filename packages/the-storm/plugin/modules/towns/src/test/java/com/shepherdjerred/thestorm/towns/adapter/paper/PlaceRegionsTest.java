package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Extent;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.area.Area.Kind;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

/** Where the Skylands buildings are protected, and who wins where they meet. */
final class PlaceRegionsTest {

  private static final Act CHEST = new Act(Action.OPEN_CONTAINER, Subject.CONTAINER);
  private static final Act BED = new Act(Action.INTERACT, Subject.BED);
  private static final Act FIGHT = new Act(Action.ATTACK_PLAYER, Subject.PLAYER);

  private static Area box(int x, int y, int z) {
    return new Area(new Corner(x, y, z), new Corner(x + 20, y + 20, z + 20));
  }

  private static Place place(String id, Weight weight, Area... areas) {
    return new Place(id, "The " + id, "", new Extent(weight, List.of(areas)));
  }

  private static final SkylandsPlaces PLACES =
      new SkylandsPlaces(
          List.of(
              place("village-1", Weight.PLACE, box(-10, 60, -10)),
              place("great-bridge-1", Weight.PLACE, box(500, 90, 0), box(530, 90, 0)),
              place("storm-spire-1", Weight.LANDMARK, box(560, 90, 0)),
              place("hermit-hut-1", Weight.FIND, box(900, 60, 0))),
          List.of(box(480, 90, 0), box(700, 90, 0)));

  private final TownsState state = new TownsState(new RegionIndex(List.of()));

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("frontier").setSpawnLocation(0, 64, 0);
    server.addSimpleWorld("skylands").setSpawnLocation(0, 64, 0);
    var config =
        ConfigFiles.load(
            Path.of("../../../server/owned/plugins/TheStorm/towns.yml"), TownsConfig.class);
    var bare =
        new TownsConfig(
            config.claims(),
            config.camps(),
            config.membership(),
            config.locks(),
            config.pvp(),
            config.denialCooldownMillis(),
            config.grief(),
            config.spawnRadiusBlocks(),
            List.of());
    assertThat(new SpawnRegions(server, state, bare, PlaceRegions.of("skylands", PLACES)))
        .isNotNull();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private Land at(int x, int y, int z) {
    return state.landAt("skylands", x, y, z);
  }

  private String regionAt(int x, int y, int z) {
    return at(x, y, z) instanceof Land.RegionLand(var region) ? region.id() : "";
  }

  @Test
  void protectionReachesEightBlocksPastABuildingOnEverySide() {
    assertThat(regionAt(588, 100, 10)).isEqualTo("sky-storm-spire-1");
    assertThat(regionAt(589, 100, 10)).isEmpty();
    assertThat(regionAt(570, 82, 10)).isEqualTo("sky-storm-spire-1");
    assertThat(regionAt(570, 81, 10)).isEmpty();
    assertThat(regionAt(570, 118, 28)).isEqualTo("sky-storm-spire-1");
    assertThat(regionAt(570, 119, 28)).isEmpty();
    assertThat(regionAt(570, 118, 29)).isEmpty();
  }

  @Test
  void landmarksWinOverPlacesAndPlacesOverTheRoad() {
    assertThat(regionAt(555, 100, 10)).as("spire and bridge").isEqualTo("sky-storm-spire-1");
    assertThat(regionAt(498, 100, 10)).as("bridge and road").isEqualTo("sky-great-bridge-1");
    assertThat(regionAt(480, 100, 10)).isEqualTo("sky-road");
    assertThat(regionAt(710, 100, 10)).isEqualTo("sky-road");
  }

  @Test
  void smallFindsAreNotProtected() {
    assertThat(at(910, 70, 10)).isInstanceOf(Land.Wilderness.class);
  }

  @Test
  void placesActAsOneWhereTheirEdgesMeet() {
    assertThat(at(555, 100, 10).sameOwnerAs(at(540, 100, 10))).isTrue();
    assertThat(at(555, 100, 10).sameOwnerAs(at(910, 70, 10))).isFalse();
  }

  @Test
  void arrivingInAPlaceIsSafeAndKeepsItsChestsAndBedsOpen() {
    var arrival = region(at(0, 64, 0));
    assertThat(arrival.id()).startsWith("arrival_");
    assertThat(arrival.permits(CHEST)).isTrue();
    assertThat(arrival.permits(BED)).isTrue();
    assertThat(arrival.permits(FIGHT)).isFalse();
    assertThat(arrival.mobSpawns().allows("NATURAL")).isFalse();
    assertThat(at(0, 64, 0).preventsPlayerDamage()).isTrue();

    var village = region(at(0, 64, 0)).areas().cuboids().getFirst();
    assertThat(village.to().x()).as("the arrival radius is unchanged").isEqualTo(32);
    assertThat(region(at(555, 100, 10)).permits(FIGHT)).isTrue();
    assertThat(at(555, 100, 10).preventsPlayerDamage()).isFalse();
  }

  @Test
  void otherWorldsKeepTheirArrivalRules() {
    var arrival = region(state.landAt("frontier", 0, 64, 0));
    assertThat(arrival.permits(CHEST)).isFalse();
    assertThat(arrival.permits(BED)).isFalse();
    assertThat(state.landAt("frontier", 570, 100, 10)).isInstanceOf(Land.Wilderness.class);
  }

  private static AdminRegion region(Land land) {
    assertThat(land).isInstanceOf(Land.RegionLand.class);
    return ((Land.RegionLand) land).region();
  }

  /** Skylands shows its own titles, so the area messages for claims stay quiet there. */
  @Test
  void areaMessagesTreatAPlaceAsWilderness() {
    var area =
        com.shepherdjerred.thestorm.towns.domain.area.Area.of(
            at(570, 100, 10),
            id -> {
              throw new AssertionError("no town here: " + id);
            },
            Set.of());
    assertThat(area.orElseThrow().kind()).isEqualTo(Kind.WILDERNESS);
  }

  @Test
  void nothingIsProtectedWhileSkylandsPublishesNoPlaces() {
    assertThat(PlaceRegions.find(new Services()).regions()).isEmpty();
  }
}
