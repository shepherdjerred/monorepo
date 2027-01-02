package com.shepherdjerred.thestorm.skyplay.domain.race;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;
import static org.assertj.core.data.Offset.offset;

import com.shepherdjerred.thestorm.skyplay.domain.race.Flight.Fix;
import com.shepherdjerred.thestorm.skyplay.domain.race.Flight.Step;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig.Rules;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class RaceRulesTest {

  private static final Course.Start START =
      new Course.Start(new Point(0, 0, -5), new Point(0, 0, 0), new Point(0, 0, 0));
  private static final Course EAST =
      course(new Point(100, 0, 0), new Point(200, 0, 0), new Point(300, 0, 0));
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  private static Course course(Point... rings) {
    return new Course("east", "East", START, List.of(rings));
  }

  private static Fix fix(double x, double y, long millis) {
    return new Fix(new Point(x, y, 0), Instant.ofEpochMilli(millis));
  }

  private static BestTime time(UUID player, long millis, long at) {
    return new BestTime(player, "east", Duration.ofMillis(millis), Instant.ofEpochMilli(at));
  }

  @Test
  void theClockRunsFromTheMomentOfTheFirstRingToTheMomentOfTheLast() {
    var flight = new Flight(EAST, 5);
    assertThat(flight.move(fix(0, 0, 0), fix(99, 0, 1_000))).isEqualTo(Step.NONE);
    assertThat(flight.elapsed(Instant.ofEpochMilli(1_000))).isZero();
    // A quarter of the way through this tick.
    assertThat(flight.move(fix(99.5, 0, 1_000), fix(101.5, 0, 1_040))).isEqualTo(Step.RING);
    assertThat(flight.elapsed(Instant.ofEpochMilli(1_510))).isEqualTo(Duration.ofMillis(500));
    assertThat(flight.move(fix(199, 4, 2_000), fix(201, 4, 2_040))).isEqualTo(Step.RING);
    assertThatIllegalStateException().isThrownBy(flight::time);
    assertThat(flight.move(fix(298.5, 0, 3_000), fix(300.5, 0, 3_040))).isEqualTo(Step.FINISHED);
    assertThat(flight.time()).isEqualTo(Duration.ofMillis(3_030 - 1_010));
  }

  @Test
  void aRingCountsOnlyInOrderForwardsAndThroughItsMiddle() {
    var flight = new Flight(EAST, 5);
    assertThat(flight.move(fix(101, 0, 0), fix(99, 0, 50))).isEqualTo(Step.NONE);
    assertThat(flight.move(fix(99, 6, 50), fix(101, 6, 100))).isEqualTo(Step.NONE);
    assertThat(flight.passed()).isZero();
    assertThat(flight.move(fix(101, 6, 100), fix(119, 6, 150))).isEqualTo(Step.NONE);
    assertThat(flight.move(fix(119, 6, 150), fix(121, 6, 200))).isEqualTo(Step.MISSED);
  }

  @Test
  void aRingFacesHalfwayThroughItsTurn() {
    var course = course(new Point(100, 0, 0), new Point(200, 0, 100), new Point(200, 0, 200));
    var facing = course.ring(1, 5).facing();
    assertThat(Math.toDegrees(Math.atan2(facing.z(), facing.x()))).isCloseTo(67.5, offset(0.001));
    assertThat(course.ring(2, 5).facing()).isEqualTo(new Point(0, 0, 1));
  }

  @Test
  void aCourseKnowsItsLineAndRefusesOneNobodyCanFly() {
    assertThat(EAST.length()).isEqualTo(300);
    assertThat(EAST.distance(new Point(150, 3, 4))).isEqualTo(5);
    assertThat(EAST.distance(new Point(310, 0, 0))).isEqualTo(10);
    assertThatIllegalArgumentException()
        .isThrownBy(() -> course(new Point(100, 0, 0), new Point(130, 30, 0), new Point(300, 0, 0)))
        .withMessageContaining("too close");
    assertThatIllegalArgumentException()
        .isThrownBy(() -> course(new Point(100, 0, 0), new Point(0, 0, 10), new Point(200, 0, 0)))
        .withMessageContaining("too sharply");
    assertThatIllegalArgumentException()
        .isThrownBy(() -> new Rules(Duration.ofSeconds(3), 2, 6, 5, Duration.ofMinutes(5)));
  }

  @Test
  void onlyTheFastestTimeOfEachPlayerStands() {
    var times = new BestTimes();
    assertThat(times.offer(time(ALICE, 20_000, 1))).isTrue();
    assertThat(times.offer(time(ALICE, 20_001, 2))).isFalse();
    assertThat(times.offer(time(BOB, 20_000, 3))).isTrue();
    // Alice flew the same time first.
    assertThat(times.fastest("east", 5))
        .containsExactly(time(ALICE, 20_000, 1), time(BOB, 20_000, 3));
    assertThat(times.rank(time(BOB, 20_000, 3))).isEqualTo(2);
    assertThat(times.offer(time(BOB, 19_999, 4))).isTrue();
    assertThat(times.fastest("east", 1)).containsExactly(time(BOB, 19_999, 4));
    times.forget(BOB);
    assertThat(times.of(BOB, "east")).isEmpty();
    assertThat(times.fastest("west", 5)).isEmpty();
  }

  @Test
  void aTimeReadsInMinutesSecondsAndThousandths() {
    assertThat(BestTime.text(Duration.ofMillis(62_005))).isEqualTo("1:02.005");
    assertThat(BestTime.text(Duration.ofMillis(9_870))).isEqualTo("0:09.870");
  }
}
