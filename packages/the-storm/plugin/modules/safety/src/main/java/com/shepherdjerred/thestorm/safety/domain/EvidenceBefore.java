package com.shepherdjerred.thestorm.safety.domain;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Where a dated evidence search starts: records strictly older than {@code time}. Records written
 * together share a time, so {@code row} also admits those at {@code time} with a lower row number;
 * zero admits none of them.
 */
public record EvidenceBefore(Instant time, long row) {
  /** What the option starts with, for example {@code before:2026-11-25}. */
  public static final String PREFIX = "before:";

  private static final Pattern VALUE =
      Pattern.compile("(\\d{4}-\\d{2}-\\d{2})(T[0-9:.]{1,18}Z)?(?:#(\\d{1,18}))?");

  public EvidenceBefore {
    if (row < 0) throw new IllegalArgumentException("Negative evidence row");
  }

  /** A date (midnight UTC) or UTC timestamp, as typed after {@link #PREFIX}. */
  public static Optional<EvidenceBefore> parse(String value) {
    var match = VALUE.matcher(value);
    if (!match.matches()) return Optional.empty();
    try {
      var time =
          match.group(2) == null
              ? LocalDate.parse(match.group(1)).atStartOfDay(ZoneOffset.UTC).toInstant()
              : Instant.parse(match.group(1) + match.group(2));
      return Optional.of(
          new EvidenceBefore(time, match.group(3) == null ? 0 : Long.parseLong(match.group(3))));
    } catch (DateTimeException invalid) {
      return Optional.empty();
    }
  }

  /** The option as a player would type it. */
  public String option() {
    return PREFIX + time + (row == 0 ? "" : "#" + row);
  }
}
