package com.shepherdjerred.thestorm.qol.domain.text;

import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import java.time.Duration;

/**
 * Short durations for players, from whole seconds rounded up: "14s", "12m 5s", "3h 20m", "2d 4h".
 */
public final class DurationText {

  private DurationText() {}

  public static String of(Duration duration) {
    if (duration.isNegative()) {
      throw new IllegalArgumentException("duration must not be negative: " + duration);
    }
    var seconds = duration.getSeconds() + (duration.getNano() > 0 ? 1 : 0);
    var days = seconds / 86_400;
    var hours = seconds % 86_400 / 3_600;
    var minutes = seconds % 3_600 / 60;
    var secs = seconds % 60;
    if (days > 0) {
      return hours > 0 ? QolCopy.durationDaysHours(days, hours) : QolCopy.durationDays(days);
    }
    if (hours > 0) {
      return minutes > 0
          ? QolCopy.durationHoursMinutes(hours, minutes)
          : QolCopy.durationHours(hours);
    }
    if (minutes > 0) {
      return secs > 0
          ? QolCopy.durationMinutesSeconds(minutes, secs)
          : QolCopy.durationMinutes(minutes);
    }
    return QolCopy.durationSeconds(secs);
  }
}
