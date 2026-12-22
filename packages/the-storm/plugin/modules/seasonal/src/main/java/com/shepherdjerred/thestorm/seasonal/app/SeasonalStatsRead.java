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
