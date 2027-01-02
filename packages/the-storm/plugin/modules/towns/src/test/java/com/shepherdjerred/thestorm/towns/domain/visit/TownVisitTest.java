package com.shepherdjerred.thestorm.towns.domain.visit;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import java.time.Instant;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class TownVisitTest {

  @ParameterizedTest
  @CsvSource({
    // One minute before and at Pacific midnight, in winter and in summer time.
    "2026-12-07T07:59:00Z, 2026-11-30",
    "2026-12-07T08:00:00Z, 2026-12-07",
    "2026-07-06T06:59:00Z, 2026-06-29",
    "2026-07-06T07:00:00Z, 2026-07-06",
  })
  void aWeekStartsOnMondayInPacificTime(Instant at, LocalDate monday) {
    assertThat(TownVisit.weekOf(at)).isEqualTo(monday);
  }

  @Test
  void membersAndExcludedAccountsAreNotVisitors() {
    var town = Fixtures.townA();
    assertThat(TownVisit.counts(town, Fixtures.OTHER_TOWN_OWNER)).isTrue();
    assertThat(TownVisit.counts(town, Fixtures.MEMBER)).isFalse();
    assertThat(TownVisit.EXCLUDED_PLAYERS).noneMatch(player -> TownVisit.counts(town, player));
  }
}
