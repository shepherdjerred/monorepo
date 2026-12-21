package com.shepherdjerred.thestorm.seasonal.app;

import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig.Running;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

/** {@link SeasonalCalendar} over the loaded content and the kill switch. */
public final class ConfiguredCalendar implements SeasonalCalendar {

  private final SeasonalConfig config;
  private final InstantSource time;
  private final SeasonalSwitch live;
  private final Set<String> eventIds;

  public ConfiguredCalendar(SeasonalConfig config, InstantSource time, SeasonalSwitch live) {
    this.config = config;
    this.time = time;
    this.live = live;
    this.eventIds =
        config.events().stream().map(event -> event.id()).collect(Collectors.toUnmodifiableSet());
  }

  @Override
  public Set<String> eventIds() {
    return eventIds;
  }

  @Override
  public boolean isActive(String eventId) {
    return occurrence(eventId, today()).isPresent();
  }

  @Override
  public boolean isShopOpen(String eventId) {
    if (!live.live()) {
      return false;
    }
    var day = today();
    return config.event(eventId).map(event -> event.isShopOpenOn(day)).orElse(false);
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
