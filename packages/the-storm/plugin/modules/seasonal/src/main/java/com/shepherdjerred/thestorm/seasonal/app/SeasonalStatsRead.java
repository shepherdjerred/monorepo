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

  record ActiveEvent(
      String id,
      String title,
      String theme,
      String currency,
      String firstDay,
      String lastDay,
      boolean inGracePeriod,
      List<ActivitySnapshot> activities) {
    public ActiveEvent {
      activities = List.copyOf(activities);
    }
  }

  record UpcomingEvent(String id, String title, String firstDay, String lastDay) {}

  record ActivitySnapshot(
      String id,
      String name,
      String kind,
      long total,
      long target,
      int participants,
      List<Standing> leaders) {
    public ActivitySnapshot {
      leaders = List.copyOf(leaders);
    }
  }

  record Standing(UUID player, String name, long value) {}
}
