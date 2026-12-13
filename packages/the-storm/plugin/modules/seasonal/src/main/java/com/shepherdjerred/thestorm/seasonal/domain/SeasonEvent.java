package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.HashSet;
import java.util.List;
import java.util.Optional;

/**
 * One annual event: its window in the configured time zone, the storm-theme catalog theme it wears,
 * what it says, and what players can do while it runs.
 */
public record SeasonEvent(
    String id,
    String title,
    String theme,
    String firstDay,
    String lastDay,
    EventCopy copy,
    String completionHunt,
    String completionGoal,
    long completionContribution,
    List<Activity> activities) {

  public SeasonEvent {
    java.util.Objects.requireNonNull(completionHunt, "completionHunt");
    java.util.Objects.requireNonNull(completionGoal, "completionGoal");
    if (!id.matches("[a-z][a-z0-9_]{0,31}")) {
      throw new IllegalArgumentException("invalid seasonal event id: " + id);
    }
    if (title.isBlank()) {
      throw new IllegalArgumentException("event title must not be blank");
    }
    if (!theme.matches("[a-z][a-z0-9_-]{0,31}")) {
      throw new IllegalArgumentException("invalid storm-theme id: " + theme);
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

  public Optional<Activity> activity(String activityId) {
    return activities.stream().filter(activity -> activity.id().equals(activityId)).findFirst();
  }

  /** The activities of one kind, in authored order. */
  public <A extends Activity> List<A> activities(Class<A> kind) {
    return activities.stream().filter(kind::isInstance).map(kind::cast).toList();
  }
}
