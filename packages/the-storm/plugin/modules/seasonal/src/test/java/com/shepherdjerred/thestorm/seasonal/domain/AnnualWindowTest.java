package com.shepherdjerred.thestorm.seasonal.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDate;
import java.time.MonthDay;
import org.junit.jupiter.api.Test;

final class AnnualWindowTest {

  private static final AnnualWindow STORMNIGHT = AnnualWindow.parse("10-25", "10-31");
  private static final AnnualWindow VIGIL = AnnualWindow.parse("12-24", "01-01");

  @Test
  void includesBothBoundaryDays() {
    assertThat(STORMNIGHT.contains(LocalDate.of(2026, 10, 24))).isFalse();
    assertThat(STORMNIGHT.contains(LocalDate.of(2026, 10, 25))).isTrue();
    assertThat(STORMNIGHT.contains(LocalDate.of(2026, 10, 31))).isTrue();
    assertThat(STORMNIGHT.contains(LocalDate.of(2026, 11, 1))).isFalse();
    assertThat(STORMNIGHT.contains(LocalDate.of(2027, 10, 28))).isTrue();
  }

  @Test
  void aWinterWindowCrossesNewYearAsOneOccurrence() {
    assertThat(VIGIL.wraps()).isTrue();
    var christmas = VIGIL.containing("winter_vigil", LocalDate.of(2026, 12, 25)).orElseThrow();
    var newYear = VIGIL.containing("winter_vigil", LocalDate.of(2027, 1, 1)).orElseThrow();

    assertThat(newYear).isEqualTo(christmas);
    assertThat(newYear.year()).isEqualTo(2026);
    assertThat(newYear.first()).isEqualTo(LocalDate.of(2026, 12, 24));
    assertThat(newYear.last()).isEqualTo(LocalDate.of(2027, 1, 1));
    assertThat(newYear.length()).isEqualTo(9);
    assertThat(newYear.dayIndex(LocalDate.of(2027, 1, 1))).isEqualTo(8);
    assertThat(newYear.isLastDay(LocalDate.of(2027, 1, 1))).isTrue();
    assertThat(VIGIL.containing("winter_vigil", LocalDate.of(2027, 1, 2))).isEmpty();
    assertThat(VIGIL.containing("winter_vigil", LocalDate.of(2026, 12, 23))).isEmpty();
  }

  @Test
  void findsTheNextAndTheLatestFinishedOccurrence() {
    assertThat(VIGIL.currentOrNext("v", LocalDate.of(2026, 12, 9)).first())
        .isEqualTo(LocalDate.of(2026, 12, 24));
    assertThat(VIGIL.currentOrNext("v", LocalDate.of(2027, 1, 1)).year()).isEqualTo(2026);
    assertThat(VIGIL.currentOrNext("v", LocalDate.of(2027, 1, 2)).year()).isEqualTo(2027);
    assertThat(STORMNIGHT.currentOrNext("s", LocalDate.of(2026, 11, 1)).year()).isEqualTo(2027);

    assertThat(VIGIL.latestEndedBefore("v", LocalDate.of(2027, 1, 1)).year()).isEqualTo(2025);
    assertThat(VIGIL.latestEndedBefore("v", LocalDate.of(2027, 1, 2)).year()).isEqualTo(2026);
    assertThat(STORMNIGHT.latestEndedBefore("s", LocalDate.of(2026, 10, 31)).year())
        .isEqualTo(2025);
    assertThat(STORMNIGHT.latestEndedBefore("s", LocalDate.of(2026, 11, 1)).year()).isEqualTo(2026);
  }

  @Test
  void leapYearsOnlyLengthenWindowsOverFebruary() {
    assertThat(VIGIL.shortestLength()).isEqualTo(9);
    assertThat(AnnualWindow.parse("02-20", "03-05").shortestLength()).isEqualTo(14);
    assertThat(AnnualWindow.parse("02-20", "03-05").startingIn("x", 2028).length()).isEqualTo(15);
    assertThatThrownBy(() -> new AnnualWindow(MonthDay.of(2, 29), MonthDay.of(3, 3)))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
