package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;

/** Strict repository-owned seasonal event content. */
public record SeasonalConfig(String mainWorld, String timeZone, List<SeasonEvent> events) {

  public SeasonalConfig {
    if (mainWorld.isBlank()) {
      throw new IllegalArgumentException("mainWorld must not be blank");
    }
    ZoneId.of(timeZone);
    events = List.copyOf(events);
    if (events.isEmpty()) {
      throw new IllegalArgumentException("at least one seasonal event is required");
    }
    var ids = new HashSet<String>();
    var currencies = new HashSet<String>();
    var aliases = new HashSet<String>();
    for (var event : events) {
      if (!ids.add(event.id())) {
        throw new IllegalArgumentException("duplicate seasonal event: " + event.id());
      }
      if (!currencies.add(event.currency())) {
        throw new IllegalArgumentException("duplicate seasonal currency: " + event.currency());
      }
      if (!event.commandAlias().isEmpty() && !aliases.add(event.commandAlias())) {
        throw new IllegalArgumentException(
            "duplicate seasonal commandAlias: " + event.commandAlias());
      }
    }
  }

  public ZoneId zone() {
    return ZoneId.of(timeZone);
  }

  public Optional<SeasonEvent> event(String id) {
    return events.stream().filter(event -> event.id().equals(id)).findFirst();
  }

  /** The events running on {@code day} with their occurrences, in authored order. */
  public List<Running> runningOn(LocalDate day) {
    return events.stream()
        .flatMap(event ->
            event
                .window()
                .containing(event.id(), day)
                .map(found -> new Running(event, found))
                .stream())
        .toList();
  }

  /** The events currently in their post-event shop grace window on {@code day}. */
  public List<Running> inGracePeriodOn(LocalDate day) {
    return events.stream()
        .flatMap(event -> event.gracePeriodOn(day).map(found -> new Running(event, found)).stream())
        .toList();
  }

  /** The next {@code limit} occurrences that start after {@code day}, soonest first. */
  public List<Running> startingAfter(LocalDate day, int limit) {
    return events.stream()
        .map(event -> {
          var window = event.window();
          var next = window.currentOrNext(event.id(), day);
          return new Running(
              event, next.contains(day) ? window.startingIn(event.id(), next.year() + 1) : next);
        })
        .sorted(
            Comparator.comparing((Running running) -> running.occurrence().first())
                .thenComparing(running -> running.event().id()))
        .limit(limit)
        .toList();
  }

  /** An event paired with one of its occurrences. */
  public record Running(SeasonEvent event, Occurrence occurrence) {
    public Running {
      if (!event.id().equals(occurrence.eventId())) {
        throw new IllegalArgumentException("occurrence belongs to another event");
      }
    }
  }
}
