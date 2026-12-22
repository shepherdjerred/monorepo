package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;

/**
 * One annual event: its window in the configured time zone, optional post-event shop grace days,
 * optional command alias, the storm-theme catalog theme it wears, what it says, and what players
 * can do while it runs.
 */
public record SeasonEvent(
    String id,
    String title,
    String theme,
    String currency,
    String firstDay,
    String lastDay,
    int shopGraceDays,
    String commandAlias,
    EventCopy copy,
    String completionHunt,
    String completionGoal,
    long completionContribution,
    List<Activity> activities) {

  private static final int MAX_GRACE_DAYS = 14;
  private static final int MAX_EXPIRY_LOOKBACK_DAYS = 60;

  public SeasonEvent {
    Objects.requireNonNull(commandAlias, "commandAlias");
    Objects.requireNonNull(completionHunt, "completionHunt");
    Objects.requireNonNull(completionGoal, "completionGoal");
    if (!id.matches("[a-z][a-z0-9_]{0,31}")) {
      throw new IllegalArgumentException("invalid seasonal event id: " + id);
    }
    if (title.isBlank()) {
      throw new IllegalArgumentException("event title must not be blank");
    }
    if (!theme.matches("[a-z][a-z0-9_-]{0,31}")) {
      throw new IllegalArgumentException("invalid storm-theme id: " + theme);
    }
    if (currency == null || !currency.matches("[a-z][a-z0-9_]{0,31}")) {
      throw new IllegalArgumentException("invalid seasonal currency: " + currency);
    }
    if (shopGraceDays < 0 || shopGraceDays > MAX_GRACE_DAYS) {
      throw new IllegalArgumentException(
          "shopGraceDays must be 0.." + MAX_GRACE_DAYS + ": " + shopGraceDays);
    }
    if (!commandAlias.isEmpty()
        && (!commandAlias.matches("[a-z][a-z0-9_]{0,31}") || commandAlias.equals("seasonal"))) {
      throw new IllegalArgumentException("invalid seasonal commandAlias: " + commandAlias);
    }
    var window = AnnualWindow.parse(firstDay, lastDay);
    activities = List.copyOf(activities);
    if (activities.isEmpty()) {
      throw new IllegalArgumentException("an event needs at least one activity");
    }
    var ids = new HashSet<String>();
    for (var activity : activities) {
      if (!ids.add(activity.id())) {
        throw new IllegalArgumentException("duplicate activity id: " + activity.id());
      }
      if (activity instanceof Activity.Doors doors
          && doors.schedule() instanceof DoorSchedule.Advent
          && doors.doors().size() > window.shortestLength()) {
        throw new IllegalArgumentException("advent doors must not outnumber the event's days");
      }
    }
    if (!completionHunt.isEmpty()
        && activities.stream()
            .noneMatch(activity ->
                activity instanceof Activity.Hunt && activity.id().equals(completionHunt))) {
      throw new IllegalArgumentException("completionHunt must name a hunt activity");
    }
    if ((!completionGoal.isEmpty()
            && (completionContribution <= 0
                || activities.stream()
                    .noneMatch(activity ->
                        activity instanceof Activity.Goal && activity.id().equals(completionGoal))))
        || (completionGoal.isEmpty() && completionContribution != 0)
        || (!completionHunt.isEmpty() && !completionGoal.isEmpty())) {
      throw new IllegalArgumentException("invalid seasonal goal completion");
    }
  }

  public AnnualWindow window() {
    return AnnualWindow.parse(firstDay, lastDay);
  }

  /** Whether the seasonal shop & shopkeeper stay open on {@code day} (active or grace window). */
  public boolean isShopOpenOn(LocalDate day) {
    return window().containing(id, day).isPresent() || gracePeriodOn(day).isPresent();
  }

  /** The ended occurrence currently in its post-event shop grace window on {@code day}, if any. */
  public Optional<Occurrence> gracePeriodOn(LocalDate day) {
    if (shopGraceDays <= 0 || window().containing(id, day).isPresent()) {
      return Optional.empty();
    }
    var latest = window().latestEndedBefore(id, day);
    return !day.isAfter(latest.last().plusDays(shopGraceDays))
        ? Optional.of(latest)
        : Optional.empty();
  }

  /**
   * The most recent ended occurrence whose shop grace window has closed on {@code day} (within the
   * recent lookback window so currency expiry sweeps cleanly without touching distant years).
   */
  public Optional<Occurrence> expiredGraceOn(LocalDate day) {
    if (window().containing(id, day).isPresent()) {
      return Optional.empty();
    }
    var latest = window().latestEndedBefore(id, day);
    var expiryDay = latest.last().plusDays(shopGraceDays + 1L);
    if (day.isBefore(expiryDay) || day.isAfter(expiryDay.plusDays(MAX_EXPIRY_LOOKBACK_DAYS))) {
      return Optional.empty();
    }
    return Optional.of(latest);
  }

  public Optional<Activity> activity(String activityId) {
    return activities.stream().filter(activity -> activity.id().equals(activityId)).findFirst();
  }

  /** The activities of one kind, in authored order. */
  public <A extends Activity> List<A> activities(Class<A> kind) {
    return activities.stream().filter(kind::isInstance).map(kind::cast).toList();
  }
}
