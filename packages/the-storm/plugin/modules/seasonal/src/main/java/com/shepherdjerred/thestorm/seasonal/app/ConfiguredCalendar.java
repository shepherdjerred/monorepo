package com.shepherdjerred.thestorm.seasonal.app;

import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig.Running;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

/** {@link SeasonalCalendar} over the loaded content and the kill switch. */
public final class ConfiguredCalendar implements SeasonalCalendar {

  private final SeasonalConfig config;
  private final InstantSource time;
  private final SeasonalSwitch live;

  public ConfiguredCalendar(SeasonalConfig config, InstantSource time, SeasonalSwitch live) {
    this.config = config;
    this.time = time;
    this.live = live;
  }

  @Override
  public LocalDate today() {
    return LocalDate.ofInstant(time.instant(), config.zone());
  }

  @Override
  public List<Running> active(LocalDate day) {
    return live.live() ? config.runningOn(day) : List.of();
  }

  @Override
  public List<Running> upcoming(LocalDate day, int limit) {
    return config.startingAfter(day, limit);
  }

  @Override
  public Optional<Running> occurrence(String eventId, LocalDate day) {
    return active(day).stream().filter(running -> running.event().id().equals(eventId)).findFirst();
  }
}
