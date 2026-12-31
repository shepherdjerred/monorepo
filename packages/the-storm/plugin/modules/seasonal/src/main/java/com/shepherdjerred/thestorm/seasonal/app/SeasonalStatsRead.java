package com.shepherdjerred.thestorm.seasonal.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Live seasonal progress and leaderboards exported for {@code stats} ({@code stats.ts-mc.net}).
 * Published by {@code SeasonalModule} through {@code context.services()}.
 */
public interface SeasonalStatsRead {

  /** Reads a snapshot of running/grace events, upcoming events, and activity leaderboards. */
  CompletableFuture<Snapshot> snapshot();

  /** Every configured event with its running or next occurrence, in authored order. */
  List<YearlyEvent> calendar();

  /**
   * Results of every occurrence that someone took part in and that started in 2026 or later,
   * running or over. Names and rewards come from today's configuration, so an occurrence read after
   * its event was edited is described by the edit. An event no longer configured is left out.
   */
  CompletableFuture<List<Result>> results();

  /** {@code activities} includes those without results, such as shops and quests. */
  record YearlyEvent(EventMeta meta, Dates dates, List<ActivityMeta> activities) {
    public YearlyEvent {
      activities = List.copyOf(activities);
    }
  }

  record Dates(String firstDay, String lastDay) {}

  /** {@code year} is the one it starts in. {@code complete} means nothing more can count. */
  record Edition(int year, boolean complete, int participants) {}

  record Result(EventMeta meta, Dates dates, Edition edition, List<ActivityResult> activities) {
    public Result {
      activities = List.copyOf(activities);
    }
  }

  /**
   * {@code milestones} are the totals (goal) or finds (hunt) that paid out, rising. Places up to
   * {@code prizedPlaces} won a contest prize; 0 for other activities.
   */
  record ActivityResult(ActivitySnapshot activity, List<Long> milestones, int prizedPlaces) {
    public ActivityResult {
      milestones = List.copyOf(milestones);
    }
  }

  record Snapshot(
      String timeZone, List<ActiveEvent> activeEvents, List<UpcomingEvent> upcomingEvents) {
    public Snapshot {
      activeEvents = List.copyOf(activeEvents);
      upcomingEvents = List.copyOf(upcomingEvents);
    }
  }

  record EventMeta(String id, String title, String theme, String currency) {}

  record EventWindow(String firstDay, String lastDay, boolean inGracePeriod) {}

  record ActiveEvent(EventMeta meta, EventWindow window, List<ActivitySnapshot> activities) {
    public ActiveEvent {
      activities = List.copyOf(activities);
    }

    public String id() {
      return meta.id();
    }

    public String title() {
      return meta.title();
    }

    public String theme() {
      return meta.theme();
    }

    public String currency() {
      return meta.currency();
    }

    public String firstDay() {
      return window.firstDay();
    }

    public String lastDay() {
      return window.lastDay();
    }

    public boolean inGracePeriod() {
      return window.inGracePeriod();
    }
  }

  record UpcomingEvent(String id, String title, String firstDay, String lastDay) {}

  record ActivityMeta(String id, String name, String kind) {}

  record ActivityMetrics(long total, long target, int participants) {}

  record ActivitySnapshot(ActivityMeta meta, ActivityMetrics metrics, List<Standing> leaders) {
    public ActivitySnapshot {
      leaders = List.copyOf(leaders);
    }

    public String id() {
      return meta.id();
    }

    public String name() {
      return meta.name();
    }

    public String kind() {
      return meta.kind();
    }

    public long total() {
      return metrics.total();
    }

    public long target() {
      return metrics.target();
    }

    public int participants() {
      return metrics.participants();
    }
  }

  record Standing(UUID player, String name, long value) {}
}
