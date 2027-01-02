package com.shepherdjerred.thestorm.skyplay.domain.race;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.domain.isles.BlockChunk;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** The shipped courses, flown through the shipped world. */
final class CoursesTest {

  private static final Isles ISLES = IslesResources.read(1731);
  private static final RacesConfig RACES =
      ConfigFiles.load(
              Path.of("../../../server/owned/plugins/TheStorm/skyplay.json"), SkyplayConfig.class)
          .races();

  private final Map<List<Integer>, BlockChunk> chunks = new HashMap<>();

  static Stream<Course> courses() {
    return RACES.courses().stream();
  }

  private boolean solid(Point at) {
    var x = (int) Math.floor(at.x());
    var z = (int) Math.floor(at.z());
    return chunks
            .computeIfAbsent(List.of(x >> 4, z >> 4), key -> ISLES.chunk(key.get(0), key.get(1)))
            .get(x, (int) Math.floor(at.y()), z)
        != null;
  }

  /** Every block within {@code reach} of {@code at} is air. */
  private void assertOpen(Point at, int reach, String where) {
    for (var x = -reach; x <= reach; x += 2) {
      for (var y = -reach; y <= reach; y += 2) {
        for (var z = -reach; z <= reach; z += 2) {
          assertThat(solid(at.plus(new Point(x, y, z)))).as("%s near %s", where, at).isFalse();
        }
      }
    }
  }

  @ParameterizedTest
  @MethodSource("courses")
  void startsOnTheDeckOfASkyport(Course course) {
    var start = course.start();
    var down = new Point(0, -1, 0);
    for (var stand : List.of(start.deck(), start.board())) {
      assertThat(solid(stand.plus(down))).isTrue();
      assertThat(solid(stand)).isFalse();
      assertThat(solid(stand.minus(down))).isFalse();
    }
    assertOpen(start.launch(), 2, "launch");
  }

  @ParameterizedTest
  @MethodSource("courses")
  void hasOpenRings(Course course) {
    for (var ring : course.rings()) {
      assertOpen(ring, (int) Math.ceil(RACES.rules().radius()) + 2, "ring");
    }
  }

  /**
   * A pilot who only ever steers at the next ring gets round, whether they fly low, straight or
   * high.
   */
  @ParameterizedTest
  @MethodSource("courses")
  void canBeFlownWithoutTouchingAnything(Course course) {
    for (var miss : List.of(-3.0, 0.0, 3.0)) {
      var pilot = new Pilot(course, RACES.rules(), miss);
      var flight = pilot.fly();
      assertThat(flight.passed()).as("%s %s", course.id(), miss).isEqualTo(course.rings().size());
      assertThat(flight.time()).isBetween(Duration.ofSeconds(10), Duration.ofMinutes(2));
      pilot.track().forEach(at -> assertOpen(at, 2, "flight"));
    }
  }
}
