package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class PuzzleTest {
  private static final Instant NOW = Instant.parse("2026-11-07T12:00:00Z");

  @Test
  void everyShippedRiddleCanBeAsked() {
    var random = new SplittableRandom(3);
    assertThat(LandmarksCopy.roomsRiddles()).hasSizeGreaterThanOrEqualTo(12);
    for (var line : LandmarksCopy.roomsRiddles()) {
      var right = line.substring(line.indexOf(" = ") + 3, line.indexOf(" | "));
      var places = new ArrayList<Integer>();
      for (var k = 0; k < 40; k++) {
        var riddle = Riddle.parse(line, random);
        assertThat(riddle.answers().get(riddle.right())).isEqualTo(right);
        places.add(riddle.right());
      }
      // The right answer is not always over the same mark.
      assertThat(places).contains(0, 1, 2, 3);
    }
  }

  @Test
  void aRiddleWithoutFourAnswersIsRefused() {
    assertThatThrownBy(() -> Riddle.parse("Why? = a | b | c", new SplittableRandom(1)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Riddle.parse("Why? = a | b | c | a", new SplittableRandom(1)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Riddle.parse("Why?", new SplittableRandom(1)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void anEchoGetsLongerAndEnds() {
    for (var seed = 0; seed < 20; seed++) {
      var echo = new Echo(List.of(3, 4), 4, new SplittableRandom(seed));
      assertThat(echo.notes()).hasSize(3);
      assertThat(echo.ring(echo.notes().get(0))).isEqualTo(Echo.Heard.RIGHT);
      assertThat(echo.ring(echo.notes().get(1))).isEqualTo(Echo.Heard.RIGHT);
      assertThat(echo.ring(echo.notes().get(2))).isEqualTo(Echo.Heard.ROUND);
      assertThat(echo.progress()).isEqualTo(0.5);
      var second = echo.notes();
      assertThat(second).hasSize(4);
      for (var k = 1; k < second.size(); k++) {
        assertThat(second.get(k)).isNotEqualTo(second.get(k - 1));
      }
      for (var k = 0; k < 3; k++) echo.ring(second.get(k));
      assertThat(echo.ring(second.get(3))).isEqualTo(Echo.Heard.DONE);
      assertThat(echo.progress()).isEqualTo(1);
    }
  }

  @Test
  void aWrongNoteStartsTheSameRoundAgain() {
    var echo = new Echo(List.of(3), 4, new SplittableRandom(5));
    var notes = echo.notes();
    echo.ring(notes.get(0));
    assertThat(echo.ring((notes.get(1) + 1) % 4)).isEqualTo(Echo.Heard.WRONG);
    assertThat(echo.notes()).isEqualTo(notes);
    assertThat(echo.ring(notes.get(0))).isEqualTo(Echo.Heard.RIGHT);
  }

  @Test
  void aMarkCountsOnceSomebodyStoodOnIt() {
    var marks = new Marks(List.of(new Spot(0, 0, 0), new Spot(6, 0, 0)), Duration.ofSeconds(1));
    var first = List.of(new Spot(0.5, 0, 0));
    assertThat(marks.look(first, NOW)).isEmpty();
    assertThat(marks.look(first, NOW.plusMillis(900))).isEmpty();
    assertThat(marks.look(first, NOW.plusMillis(1000))).hasValue(0);
    // Staying on it changes nothing.
    assertThat(marks.look(first, NOW.plusMillis(5000))).isEmpty();
    assertThat(marks.look(List.of(new Spot(3, 0, 0)), NOW.plusMillis(5100))).isEmpty();
    assertThat(marks.look(first, NOW.plusMillis(5200))).isEmpty();
    assertThat(marks.look(first, NOW.plusMillis(6200))).hasValue(0);
  }

  @Test
  void walkingAcrossAMarkOrUnderItDoesNotCount() {
    var marks = new Marks(List.of(new Spot(0, 8, 0)), Duration.ofSeconds(1));
    assertThat(marks.look(List.of(new Spot(0, 8, 0)), NOW)).isEmpty();
    assertThat(marks.look(List.of(new Spot(4, 8, 0)), NOW.plusMillis(700))).isEmpty();
    assertThat(marks.look(List.of(new Spot(0, 8, 0)), NOW.plusMillis(1200))).isEmpty();
    for (var k = 0; k < 5; k++) {
      assertThat(marks.look(List.of(new Spot(0, 0, 0)), NOW.plusSeconds(10 + k))).isEmpty();
    }
  }
}
