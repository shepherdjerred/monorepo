package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;

/** Builds {@link SeasonalStatsRead.Snapshot} asynchronously from {@link SeasonalStore}. */
final class SeasonalStatsService implements SeasonalStatsRead {

  private static final int LEADER_LIMIT = 25;
  private static final int UPCOMING_LIMIT = 4;

  private final SeasonalRuntime runtime;

  SeasonalStatsService(SeasonalRuntime runtime) {
    this.runtime = runtime;
  }

  @Override
  public CompletableFuture<Snapshot> snapshot() {
    var today = runtime.today();
    var upcoming =
        runtime.calendar().upcoming(today, UPCOMING_LIMIT).stream()
            .map(item ->
                new UpcomingEvent(
                    item.event().id(),
                    item.event().title(),
                    item.occurrence().first().toString(),
                    item.occurrence().last().toString()))
            .toList();
    if (!runtime.live().live()) {
      return CompletableFuture.completedFuture(
          new Snapshot(runtime.config().timeZone(), List.of(), upcoming));
    }
    var events = new LinkedHashMap<String, Entry>();
    for (var running : runtime.calendar().active(today)) {
      events.put(running.event().id(), new Entry(running, false));
    }
    for (var grace : runtime.config().inGracePeriodOn(today)) {
      events.putIfAbsent(grace.event().id(), new Entry(grace, true));
    }
    var activeFuture = CompletableFuture.<List<ActiveEvent>>completedFuture(List.of());
    for (var entry : events.values()) {
      activeFuture = activeFuture.thenCombine(buildEvent(entry), SeasonalStatsService::append);
    }
    return activeFuture.thenApply(
        active -> new Snapshot(runtime.config().timeZone(), active, upcoming));
  }

  private CompletableFuture<ActiveEvent> buildEvent(Entry entry) {
    var running = entry.running();
    var event = running.event();
    var server = runtime.plugin().getServer();
    var listFuture = CompletableFuture.<List<ActivitySnapshot>>completedFuture(List.of());
    for (var activity : event.activities()) {
      if (!hasStats(activity)) {
        continue;
      }
      var ref = ActivityRef.of(running.occurrence(), activity);
      var one =
          runtime
              .store()
              .activitySummary(ref, activity, LEADER_LIMIT)
              .thenApply(summary -> toSnapshot(server, activity, summary));
      listFuture = listFuture.thenCombine(one, SeasonalStatsService::append);
    }
    return listFuture.thenApply(activities ->
        new ActiveEvent(
            new EventMeta(event.id(), event.title(), event.theme(), event.currency()),
            new EventWindow(
                running.occurrence().first().toString(),
                running.occurrence().last().toString(),
                entry.grace()),
            activities));
  }

  private static boolean hasStats(Activity activity) {
    return activity instanceof Activity.Doors
        || activity instanceof Activity.Hunt
        || activity instanceof Activity.Goal
        || activity instanceof Activity.Contest;
  }

  private static ActivitySnapshot toSnapshot(
      Server server, Activity activity, SeasonalStore.ActivitySummary summary) {
    var kind =
        switch (activity) {
          case Activity.Doors _ -> "doors";
          case Activity.Hunt _ -> "hunt";
          case Activity.Goal _ -> "goal";
          case Activity.Contest _ -> "contest";
          default -> "other";
        };
    long target =
        switch (activity) {
          case Activity.Doors doors -> doors.doors().size();
          case Activity.Hunt hunt -> hunt.items().size();
          case Activity.Goal goal -> goal.target();
          default -> 0L;
        };
    var leaders =
        summary.leaders().stream()
            .map(leader -> {
              var name = server.getOfflinePlayer(leader.player()).getName();
              return new Standing(
                  leader.player(),
                  name == null ? leader.player().toString() : name,
                  leader.value());
            })
            .toList();
    return new ActivitySnapshot(
        new ActivityMeta(activity.id(), activity.name(), kind),
        new ActivityMetrics(summary.total(), target, summary.participants()),
        leaders);
  }

  private static <T> List<T> append(List<T> existing, T value) {
    var next = new ArrayList<T>(existing);
    next.add(value);
    return List.copyOf(next);
  }

  private record Entry(SeasonalConfig.Running running, boolean grace) {}
}
