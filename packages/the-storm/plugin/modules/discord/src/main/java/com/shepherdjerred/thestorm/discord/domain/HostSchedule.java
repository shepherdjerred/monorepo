package com.shepherdjerred.thestorm.discord.domain;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;

/**
 * Pure schedule evaluation for waking-hours host presence. Supports both daytime windows (e.g.
 * 10:00..23:00) and overnight wrap-around windows, plus manual overrides from Discord DM.
 */
public record HostSchedule(ZoneId zone, LocalTime start, LocalTime end) {

  /** Manual override mode toggled by the host via Discord DM. */
  public enum Mode {
    AUTO,
    FORCE_ON,
    FORCE_OFF
  }

  public HostSchedule {
    if (start.equals(end)) {
      throw new IllegalArgumentException("start and end times must differ");
    }
  }

  /** Whether the virtual host should be active at {@code now} under {@code mode}. */
  public boolean isActive(Instant now, Mode mode) {
    return switch (mode) {
      case FORCE_ON -> true;
      case FORCE_OFF -> false;
      case AUTO -> withinWindow(now.atZone(zone).toLocalTime());
    };
  }

  /** Whether {@code localTime} falls within {@code [start, end)}. */
  public boolean withinWindow(LocalTime localTime) {
    if (start.isBefore(end)) {
      return !localTime.isBefore(start) && localTime.isBefore(end);
    }
    return !localTime.isBefore(start) || localTime.isBefore(end);
  }
}
