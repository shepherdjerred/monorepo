package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Signal;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.jspecify.annotations.Nullable;

/**
 * Collects goal and contest contributions on the main thread and saves them in one batch a few
 * seconds after the first unsaved one (a one-shot debounce, not a repeating timer). Saving redraws
 * goal bars, announces new tiers and delivers the rewards they earned.
 */
final class Contributions {

  static final Duration DEBOUNCE = Duration.ofSeconds(3);

  private final SeasonalRuntime runtime;
  private final GoalBars bars;
  private final Deliveries deliveries;
  private final Optional<DiscordRelay> discord;
  private final Map<ActivityRef, Pending> pending = new LinkedHashMap<>();
  private @Nullable Cancellable flush;

  private record Pending(
      SeasonalRuntime.Active<? extends Activity> active, Map<UUID, Long> deltas) {}

  Contributions(
      SeasonalRuntime runtime,
      GoalBars bars,
      Deliveries deliveries,
      Optional<DiscordRelay> discord) {
    this.runtime = runtime;
    this.bars = bars;
    this.deliveries = deliveries;
    this.discord = discord;
  }

  /** Whether any running goal or contest scores {@code signal}. */
  boolean counts(Signal signal) {
    return metrics().stream().anyMatch(active -> metricOf(active.activity()).score(signal) != 0);
  }

  /** Adds {@code signal} to every running goal and contest that scores it. */
  void record(UUID player, Signal signal) {
    record(player, signal, null);
  }

  /**
   * Like {@link #record(UUID, Signal)}, limited to one event's activities when {@code eventId} is
   * set.
   */
  void record(UUID player, Signal signal, @Nullable String eventId) {
    for (var active : metrics()) {
      if (eventId != null && !active.ref().eventId().equals(eventId)) {
        continue;
      }
      var score = metricOf(active.activity()).score(signal);
      if (score != 0) {
        pending
            .computeIfAbsent(active.ref(), ignored -> new Pending(active, new HashMap<>()))
            .deltas()
            .merge(player, score, Long::sum);
        if (score > 0) {
          runtime
              .analytics()
              .game(
                  player,
                  ProductAnalytics.GameEvent.SEASONAL_GOAL_CONTRIBUTED,
                  Map.of(
                      "event",
                      active.ref().eventId(),
                      "activity",
                      active.activity().id(),
                      "amount",
                      score));
        }
      }
    }
    if (!pending.isEmpty() && flush == null) {
      flush =
          runtime
              .scheduler()
              .runOnMainThreadLater(
                  DEBOUNCE,
                  () -> {
                    flush = null;
                    flush();
                  });
    }
  }

  /** The running goals and contests that accept {@code /seasonal deliver} of {@code material}. */
  List<SeasonalRuntime.Active<? extends Activity>> deliverableTo(String material) {
    return metrics().stream()
        .filter(active -> metricOf(active.activity()).deliverable().contains(material))
        .toList();
  }

  /** Saves every pending contribution now. */
  void flush() {
    if (flush != null) {
      flush.cancel();
      flush = null;
    }
    if (pending.isEmpty()) {
      return;
    }
    var batches = new ArrayList<SeasonalStore.TallyBatch>();
    var goals = new HashMap<ActivityRef, SeasonalRuntime.Active<? extends Activity>>();
    var contributorsByRef = new HashMap<ActivityRef, Set<UUID>>();
    for (var entry : pending.values()) {
      var goal =
          entry.active().activity() instanceof Activity.Goal g
              ? Optional.of(g)
              : Optional.<Activity.Goal>empty();
      var event = entry.active().running().event();
      long completion =
          event.completionGoal().equals(entry.active().activity().id())
              ? event.completionContribution()
              : 0;
      batches.add(
          new SeasonalStore.TallyBatch(
              entry.active().ref(), entry.deltas(), goal, completion, event.title()));
      goals.put(entry.active().ref(), entry.active());
      contributorsByRef.put(entry.active().ref(), Set.copyOf(entry.deltas().keySet()));
    }
    pending.clear();
    var _ =
        runtime
            .store()
            .tally(batches, runtime.time().instant())
            .whenCompleteAsync(
                (outcomes, failure) -> {
                  if (failure != null) {
                    runtime.logger().error("Seasonal contributions could not be saved", failure);
                    return;
                  }
                  outcomes.forEach(outcome ->
                      settle(
                          outcome,
                          goals.get(outcome.ref()),
                          contributorsByRef.getOrDefault(outcome.ref(), Set.of())));
                  for (var batch : batches) {
                    if (batch.completionContribution() > 0) {
                      batch.deltas().keySet().forEach(deliveries::deliverTitles);
                    }
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void settle(
      SeasonalStore.TallyOutcome outcome,
      SeasonalRuntime.@Nullable Active<? extends Activity> active,
      Set<UUID> contributors) {
    var server = runtime.plugin().getServer();
    if (!outcome.crossed().isEmpty()) {
      bars.pulse(outcome.ref(), outcome.after(), server.getOnlinePlayers());
    } else {
      var targets = contributors.stream().map(server::getPlayer).filter(Objects::nonNull).toList();
      bars.pulse(outcome.ref(), outcome.after(), targets);
    }
    if (active != null && active.activity() instanceof Activity.Goal goal) {
      for (var tier : outcome.crossed()) {
        var milestone =
            SeasonalCopy.goalMilestone(
                goal.name(),
                SeasonalText.number(tier.at()),
                SeasonalText.number(goal.minContribution()),
                goal.howTo());
        server.broadcast(HouseStyle.success(active.title(), Component.text(milestone)));
        discord.ifPresent(relay -> relay.onSeasonalGoalMilestone(active.title(), milestone));
      }
    }
    for (var player : outcome.rewarded()) {
      var online = runtime.plugin().getServer().getPlayer(player);
      if (online != null) {
        deliveries.deliver(online);
      }
    }
  }

  private List<SeasonalRuntime.Active<? extends Activity>> metrics() {
    var all = new ArrayList<SeasonalRuntime.Active<? extends Activity>>();
    all.addAll(runtime.active(Activity.Goal.class));
    all.addAll(runtime.active(Activity.Contest.class));
    return all;
  }

  private static Metric metricOf(Activity activity) {
    return switch (activity) {
      case Activity.Goal goal -> goal.metric();
      case Activity.Contest contest -> contest.metric();
      case Activity.Doors _,
          Activity.Hunt _,
          Activity.Drops _,
          Activity.XpBoost _,
          Activity.Content _ ->
          throw new IllegalArgumentException(activity.id() + " has no metric");
    };
  }
}
