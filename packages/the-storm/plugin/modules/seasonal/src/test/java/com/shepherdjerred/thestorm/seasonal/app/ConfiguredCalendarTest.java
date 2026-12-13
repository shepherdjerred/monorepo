package com.shepherdjerred.thestorm.seasonal.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;

final class ConfiguredCalendarTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml");

  @Test
  void activeEventsFollowTheKillSwitchAndTheLocalDate() {
    var live = new AtomicBoolean(true);
    // 2027-01-02 07:00 UTC is still January 1 in Los Angeles.
    var calendar =
        new ConfiguredCalendar(
            SeasonalYaml.load(SHIPPED),
            InstantSource.fixed(Instant.parse("2027-01-02T07:00:00Z")),
            live::get);

    assertThat(calendar.today()).isEqualTo(LocalDate.of(2027, 1, 1));
    assertThat(calendar.active(calendar.today())).hasSize(1);
    assertThat(
            calendar.occurrence("winter_vigil", calendar.today()).orElseThrow().occurrence().year())
        .isEqualTo(2026);
    assertThat(calendar.occurrence("stormnight", calendar.today())).isEmpty();

    live.set(false);
    assertThat(calendar.active(calendar.today())).isEmpty();
    assertThat(calendar.occurrence("winter_vigil", calendar.today())).isEmpty();
    assertThat(calendar.upcoming(calendar.today(), 5)).isNotEmpty();
  }

  @Test
  void upcomingListsTheNextStartsSoonestFirst() {
    var calendar =
        new ConfiguredCalendar(
            SeasonalYaml.load(SHIPPED),
            InstantSource.fixed(Instant.parse("2026-12-26T20:00:00Z")),
            () -> true);

    var upcoming = calendar.upcoming(LocalDate.of(2026, 12, 26), 3);

    assertThat(upcoming)
        .extracting(running -> running.event().id(), running -> running.occurrence().year())
        .containsExactly(
            tuple("deep_freeze", 2027), tuple("heartstorm", 2027), tuple("green_gale", 2027));
  }
}
