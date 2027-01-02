package com.shepherdjerred.thestorm.skylands.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import java.util.Comparator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class IslesPlacesTest {
  private static final SkylandsPlaces PLACES = IslesPlaces.of(IslesResources.read(1731));

  @ParameterizedTest
  @CsvSource({
    "storm-spire-1, Thunderhead Spire, Storm Spire, LANDMARK",
    "skyport-1, Windrest Skyport, Skyport, PLACE",
    "village-1, Hearthfall, The village at the heart of Skylands, PLACE",
    "village-25, Cinderwell, Village, PLACE",
    "great-bridge-1, Hubgate Bridge, The Great Skyway, PLACE",
    "hermit-hut-3, Hermit's Hut, '', FIND",
    "skyship-wreck-2, Skyship Wreck, '', PLACE"
  })
  void namesEveryStructure(String id, String name, String description, Weight weight) {
    var place = place(id);

    assertThat(place.name()).isEqualTo(name);
    assertThat(place.description()).isEqualTo(description);
    assertThat(place.extent().weight()).isEqualTo(weight);
  }

  @Test
  void idsAreUniqueAndEveryPlaceTakesUpSpace() {
    assertThat(PLACES.places()).extracting(Place::id).doesNotHaveDuplicates();
    assertThat(PLACES.places())
        .allSatisfy(p -> {
          assertThat(p.extent().areas()).as(p.id()).isNotEmpty();
          assertThat(p.extent().areas()).as(p.id()).allSatisfy(IslesPlacesTest::isBox);
        });
  }

  @Test
  void theFirstVillageIsTheOneByTheArrival() {
    var arrival = IslesResources.read(1731).arrival().at();
    var nearest =
        PLACES.places().stream()
            .filter(p -> p.id().startsWith("village-"))
            .min(
                Comparator.comparingDouble(p -> {
                  var area = p.extent().areas().getFirst();
                  return Math.hypot(
                      (area.low().x() + area.high().x()) / 2.0 - arrival.x(),
                      (area.low().z() + area.high().z()) / 2.0 - arrival.z());
                }))
            .orElseThrow();

    assertThat(nearest.id()).isEqualTo("village-1");
  }

  @Test
  void aBrokenBridgeSaysSo() {
    assertThat(PLACES.places())
        .filteredOn(p -> p.id().startsWith("great-bridge"))
        .extracting(Place::name)
        .anyMatch(n -> n.startsWith("The Broken "))
        .noneMatch(n -> n.contains("The The") || n.contains("Broken The"));
  }

  @Test
  void aBridgeIsHuggedByManySmallBoxes() {
    assertThat(place("great-bridge-1").extent().areas())
        .hasSizeGreaterThan(5)
        .allSatisfy(a -> assertThat(a.high().x() - a.low().x()).isLessThan(64));
  }

  @Test
  void theRoadIsInBoxesNoWiderThanAChunk() {
    assertThat(PLACES.road())
        .hasSizeGreaterThan(100)
        .allSatisfy(a -> {
          isBox(a);
          assertThat(a.high().x() - a.low().x()).isLessThan(16);
          assertThat(a.high().z() - a.low().z()).isLessThan(16);
        });
  }

  private static Place place(String id) {
    return PLACES.places().stream().filter(p -> p.id().equals(id)).findFirst().orElseThrow();
  }

  private static void isBox(Area a) {
    assertThat(a.low().x()).isLessThanOrEqualTo(a.high().x());
    assertThat(a.low().y()).isLessThanOrEqualTo(a.high().y());
    assertThat(a.low().z()).isLessThanOrEqualTo(a.high().z());
  }
}
