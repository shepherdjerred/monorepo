package com.shepherdjerred.thestorm.world.domain;

import java.util.List;

/** A read-only bulletin from the present world state and the historical Storm archives. */
public final class CrierNews {

  private static final long TICKS_PER_DAY = 24_000L;

  private CrierNews() {}

  /** One bulletin per request. Full game time chooses a stable archive item for that day. */
  public static List<String> bulletin(
      long fullTime, long time, boolean storming, boolean thundering) {
    if (fullTime < 0 || time < 0 || time >= TICKS_PER_DAY) {
      throw new IllegalArgumentException("invalid world clock");
    }
    var day = Math.floorDiv(fullTime, TICKS_PER_DAY);
    var phase =
        time < 6_000
            ? WorldCopy.crierPhaseMorning()
            : time < 12_000
                ? WorldCopy.crierPhaseAfternoon()
                : time < 18_000 ? WorldCopy.crierPhaseEvening() : WorldCopy.crierPhaseNight();
    var weather =
        thundering
            ? WorldCopy.weatherThunder()
            : storming ? WorldCopy.weatherRain() : WorldCopy.weatherClear();
    var archives = WorldCopy.crierArchives();
    return List.of(
        WorldCopy.crierBulletin(phase, weather), archives.get(Math.floorMod(day, archives.size())));
  }
}
