package com.shepherdjerred.thestorm.seasonal.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class FountainSeasonTest {

  @ParameterizedTest
  @CsvSource({
    "2026-12-20, false",
    "2026-12-21, true",
    "2026-12-23, true",
    "2026-12-24, true",
    "2027-01-01, true",
    "2027-01-02, true",
    "2027-01-04, true",
    "2027-01-05, false",
    "2027-12-21, true",
    "2028-01-05, false"
  })
  void coversThreeCompleteLocalDaysBeforeAndAfterTheCrossYearEvent(String day, boolean lantern) {
    var window = AnnualWindow.parse("12-24", "01-01");
    assertThat(FountainSeason.includes(window, LocalDate.parse(day))).isEqualTo(lantern);
  }

  @ParameterizedTest
  @CsvSource({"2027-12-30, true", "2028-01-05, true", "2028-01-06, false"})
  void includesBuffersAcrossNewYearEvenWhenTheEventDoesNotWrap(String day, boolean lantern) {
    var window = AnnualWindow.parse("01-02", "01-02");
    assertThat(FountainSeason.includes(window, LocalDate.parse(day))).isEqualTo(lantern);
  }
}
