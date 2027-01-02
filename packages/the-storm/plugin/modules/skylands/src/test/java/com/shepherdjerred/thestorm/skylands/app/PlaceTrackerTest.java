package com.shepherdjerred.thestorm.skylands.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.skylands.app.PlaceTracker.Notice;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Extent;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Players walk along x at y 64, z 0, past places that lie on that line. */
final class PlaceTrackerTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  private static Area from(int low, int high) {
    return new Area(new Corner(low, 60, -10), new Corner(high, 80, 10));
  }

  private static Place place(String id, Weight weight, Area... areas) {
    return new Place(id, "The " + id, "About " + id, new Extent(weight, List.of(areas)));
  }

  /**
   * The hub is at 0-50. The spire, at 200-240, stands in the middle of the monastery, 150-300. The
   * bridge has two boxes, 400-420 and 440-460. The road runs 50-500. A hut stands at 1000-1010.
   */
  private static final SkylandsPlaces PLACES =
      new SkylandsPlaces(
          List.of(
              place("monastery", Weight.PLACE, from(150, 300)),
              place("hub", Weight.PLACE, from(0, 50)),
              place("spire", Weight.LANDMARK, from(200, 240)),
              place("bridge", Weight.PLACE, from(400, 420), from(440, 460)),
              place("hut", Weight.FIND, from(1000, 1010))),
          List.of(from(50, 250), from(251, 500)));

  private final PlaceTracker tracker = new PlaceTracker(PLACES);
  private long now;

  private Optional<Notice> walk(UUID player, int x) {
    return tracker.observe(player, new Corner(x, 64, 0), now);
  }

  private Optional<Notice> walk(int x) {
    return walk(ALICE, x);
  }

  private static Notice entered(String id, boolean landmark) {
    return new Notice.Entered("The " + id, "About " + id, landmark);
  }

  @Test
  void aPlaceIsNamedFourBlocksAwayAndLeftTwelveBlocksAway() {
    assertThat(walk(995)).isEmpty();
    assertThat(walk(996)).contains(entered("hut", false));
    assertThat(walk(1005)).isEmpty();
    assertThat(walk(1022)).as("twelve blocks past the far side").isEmpty();
    assertThat(walk(1023)).contains(new Notice.Left("The hut"));
    assertThat(walk(1024)).isEmpty();
  }

  @Test
  void heightCountsToo() {
    assertThat(tracker.observe(ALICE, new Corner(1005, 85, 0), now)).isEmpty();
    assertThat(tracker.observe(ALICE, new Corner(1005, 84, 0), now))
        .contains(entered("hut", false));
  }

  @Test
  void aPlaceIsNotNamedAgainUntilItsCooldownIsOver() {
    walk(1005);
    now += 600_000;
    assertThat(walk(1040)).as("a long stay").contains(new Notice.Left("The hut"));
    now += PlaceTracker.COOLDOWN.toMillis() - 1;
    assertThat(walk(1005)).as("back before the cooldown").isEmpty();
    assertThat(walk(1040)).as("a silent visit ends silently").isEmpty();
    now += PlaceTracker.COOLDOWN.toMillis();
    assertThat(walk(1005)).contains(entered("hut", false));
  }

  @Test
  void theMostImportantOfTheNestedPlacesIsNamed() {
    assertThat(walk(170)).contains(entered("monastery", false));
    assertThat(walk(210)).as("the landmark inside it").contains(entered("spire", true));
    assertThat(walk(245)).as("still at the landmark").isEmpty();
    assertThat(walk(253)).as("back in the monastery, named moments ago").isEmpty();
    assertThat(walk(280)).isEmpty();
  }

  /** A village at 0-90 and a bridge at 80-120: equally important, and the bridge is smaller. */
  @Test
  void whereTwoEqualPlacesMeetTheSmallerIsNamedInAnyOrder() {
    var village = place("village", Weight.PLACE, from(0, 90));
    var bridge = place("bridge", Weight.PLACE, from(80, 120));
    for (var places : List.of(List.of(village, bridge), List.of(bridge, village))) {
      var meeting = new PlaceTracker(new SkylandsPlaces(places, List.of()));
      assertThat(meeting.observe(ALICE, new Corner(85, 64, 0), 0))
          .contains(entered("bridge", false));
      assertThat(meeting.observe(BOB, new Corner(40, 64, 0), 0))
          .contains(entered("village", false));
      assertThat(meeting.observe(BOB, new Corner(85, 64, 0), 0))
          .as("the first name stays until they are out of that place")
          .isEmpty();
      assertThat(meeting.observe(BOB, new Corner(103, 64, 0), 0))
          .contains(entered("bridge", false));
    }
  }

  @Test
  void landingInTheMiddleNamesOnlyTheLandmark() {
    assertThat(walk(220)).contains(entered("spire", true));
    assertThat(walk(220)).isEmpty();
  }

  @Test
  void theGapsInALongBridgeAreStillTheBridge() {
    assertThat(walk(410)).contains(entered("bridge", false));
    assertThat(walk(430)).isEmpty();
    assertThat(walk(450)).isEmpty();
  }

  @Test
  void theRoadHasItsOwnWords() {
    assertThat(walk(25)).contains(entered("hub", false));
    assertThat(walk(100))
        .contains(
            new Notice.Entered(SkylandsCopy.placeRoad(), SkylandsCopy.placeRoadAbout(), false));
    assertThat(walk(170)).as("any place matters more").contains(entered("monastery", false));
  }

  @Test
  void playersAreFollowedApartAndForgottenWhenTheyGo() {
    assertThat(walk(ALICE, 1005)).contains(entered("hut", false));
    assertThat(walk(BOB, 1005)).contains(entered("hut", false));
    tracker.forget(ALICE);
    assertThat(walk(ALICE, 1005)).contains(entered("hut", false));
    assertThat(walk(BOB, 1005)).isEmpty();
  }

  @Test
  void aWorldWithoutPlacesSaysNothing() {
    var empty = new PlaceTracker(new SkylandsPlaces(List.of(), List.of()));
    assertThat(empty.observe(ALICE, new Corner(0, 64, 0), 0)).isEmpty();
  }

  @Test
  void badBoxesAreRejected() {
    assertThatThrownBy(() -> new Area(new Corner(0, 1, 0), new Corner(0, 0, 0)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Extent(Weight.PLACE, List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
