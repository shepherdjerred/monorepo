package com.shepherdjerred.thestorm.spells.domain.geometry;

/** Vanilla weather countdowns translated into rounded-up server minutes. */
public final class WeatherForecast {

  private static final int TICKS_PER_MINUTE = 1_200;

  /** Clear-weather ticks override both the rain and thunder clocks. */
  public record Forecast(Change rain, Change thunder) {}

  public record Cycle(boolean active, int ticks) {}

  public enum Trend {
    STARTS,
    CLEARS,
    HELD_CLEAR
  }

  public record Change(Trend trend, int minutes) {}

  private WeatherForecast() {}

  public static Forecast read(int clearTicks, Cycle rain, Cycle thunder) {
    if (clearTicks > 0) {
      var clearEnds = new Change(Trend.HELD_CLEAR, minutes(clearTicks));
      return new Forecast(clearEnds, clearEnds);
    }
    return new Forecast(change(rain), change(thunder));
  }

  private static Change change(Cycle cycle) {
    return new Change(cycle.active() ? Trend.CLEARS : Trend.STARTS, minutes(cycle.ticks()));
  }

  private static int minutes(int ticks) {
    return Math.ceilDiv(Math.max(0, ticks), TICKS_PER_MINUTE);
  }
}
