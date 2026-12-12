package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;

/** The decoration includes three full local days on each side of Winter Vigil. */
public final class FountainSeason {

  private static final int BUFFER_DAYS = 3;
  private static final String EVENT = "winter_vigil";

  private FountainSeason() {}

  public static boolean displaysLantern(SeasonalConfig config, LocalDate today) {
    return config.event(EVENT).filter(event -> includes(event.window(), today)).isPresent();
  }

  static boolean includes(AnnualWindow window, LocalDate today) {
    var currentOrNext = window.currentOrNext(EVENT, today);
    if (!today.isBefore(currentOrNext.first().minusDays(BUFFER_DAYS))) {
      return true;
    }
    return !today.isAfter(window.latestEndedBefore(EVENT, today).last().plusDays(BUFFER_DAYS));
  }
}
