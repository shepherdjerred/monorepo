package com.shepherdjerred.thestorm.discord.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;

final class HostScheduleTest {

  private static final ZoneId LA = ZoneId.of("America/Los_Angeles");
  private static final HostSchedule SCHEDULE =
      new HostSchedule(LA, LocalTime.of(10, 0), LocalTime.of(23, 0));

  @Test
  void evaluatesPacificStandardAndDaylightTimeBoundaries() {
    // 2026-01-15 is PST (UTC-8): 10:00 PST = 18:00Z, 23:00 PST = next day 07:00Z
    assertThat(SCHEDULE.isActive(Instant.parse("2026-01-15T17:59:59Z"), HostSchedule.Mode.AUTO))
        .isFalse();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-01-15T18:00:00Z"), HostSchedule.Mode.AUTO))
        .isTrue();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-01-16T06:59:59Z"), HostSchedule.Mode.AUTO))
        .isTrue();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-01-16T07:00:00Z"), HostSchedule.Mode.AUTO))
        .isFalse();

    // 2026-07-15 is PDT (UTC-7): 10:00 PDT = 17:00Z, 23:00 PDT = next day 06:00Z
    assertThat(SCHEDULE.isActive(Instant.parse("2026-07-15T16:59:59Z"), HostSchedule.Mode.AUTO))
        .isFalse();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-07-15T17:00:00Z"), HostSchedule.Mode.AUTO))
        .isTrue();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-07-16T05:59:59Z"), HostSchedule.Mode.AUTO))
        .isTrue();
    assertThat(SCHEDULE.isActive(Instant.parse("2026-07-16T06:00:00Z"), HostSchedule.Mode.AUTO))
        .isFalse();
  }

  @Test
  void manualOverridesTakePrecedenceOverClock() {
    var midnightPst = Instant.parse("2026-01-16T08:00:00Z");
    var noonPst = Instant.parse("2026-01-15T20:00:00Z");
    assertThat(SCHEDULE.isActive(midnightPst, HostSchedule.Mode.FORCE_ON)).isTrue();
    assertThat(SCHEDULE.isActive(noonPst, HostSchedule.Mode.FORCE_OFF)).isFalse();
  }

  @Test
  void supportsWrapAroundScheduleAndRejectsEmptyWindow() {
    var night = new HostSchedule(LA, LocalTime.of(22, 0), LocalTime.of(4, 0));
    assertThat(night.withinWindow(LocalTime.of(23, 30))).isTrue();
    assertThat(night.withinWindow(LocalTime.of(2, 0))).isTrue();
    assertThat(night.withinWindow(LocalTime.of(12, 0))).isFalse();

    assertThatThrownBy(() -> new HostSchedule(LA, LocalTime.of(10, 0), LocalTime.of(10, 0)))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
