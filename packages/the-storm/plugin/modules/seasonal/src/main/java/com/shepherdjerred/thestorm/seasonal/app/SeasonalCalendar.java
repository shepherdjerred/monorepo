package com.shepherdjerred.thestorm.seasonal.app;

import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig.Running;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

/**
 * Which seasonal events run when, in the server's event time zone. Published through {@code
 * context.services()}; safe from any thread. While the seasonal kill switch is off nothing is
 * active, so date-gated content elsewhere closes with the events.
 */
public interface SeasonalCalendar extends ActiveSeasons.Calendar {

  /** Today's date in the event time zone. */
  LocalDate today();

  /** The events running on {@code day}, in authored order. */
  List<Running> active(LocalDate day);

  /** The next {@code limit} occurrences that start after {@code day}, soonest first. */
  List<Running> upcoming(LocalDate day, int limit);

  /** {@code eventId}'s occurrence running on {@code day}, if it is running. */
  Optional<Running> occurrence(String eventId, LocalDate day);
}
