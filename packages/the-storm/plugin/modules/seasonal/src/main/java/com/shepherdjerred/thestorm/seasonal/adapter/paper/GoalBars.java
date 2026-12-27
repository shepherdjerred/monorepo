package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.BossBarTracker;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.GoalRules;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.time.Duration;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * One boss bar per running community goal, pulsed briefly to players when they contribute or a
 * milestone is reached instead of staying pinned on screen 24/7.
 */
final class GoalBars {

  static final Duration PULSE_DURATION = Duration.ofSeconds(10);

  private final SeasonalRuntime runtime;
  private final BossBarTracker tracker;
  private final Map<ActivityRef, Shown> bars = new HashMap<>();
  private final Map<PulseKey, Cancellable> pulses = new HashMap<>();

  private record Shown(SeasonalRuntime.Active<Activity.Goal> goal, BossBar bar) {}

  private record PulseKey(UUID player, ActivityRef ref) {}

  GoalBars(SeasonalRuntime runtime, BossBarTracker tracker) {
    this.runtime = runtime;
    this.tracker = tracker;
  }

  /** Matches the tracked bars to today's running goals without pinning them on screen. */
  void reconcile() {
    var running = new HashMap<ActivityRef, SeasonalRuntime.Active<Activity.Goal>>();
    runtime.active(Activity.Goal.class).forEach(goal -> running.put(goal.ref(), goal));
    var players = runtime.plugin().getServer().getOnlinePlayers();
    bars.entrySet()
        .removeIf(entry -> {
          if (running.containsKey(entry.getKey())) {
            return false;
          }
          cancelPulsesFor(entry.getKey());
          players.forEach(player -> tracker.hide(player, entry.getValue().bar()));
          return true;
        });
    for (var goal : running.values()) {
      if (!bars.containsKey(goal.ref())) {
        var bar =
            BossBar.bossBar(Component.empty(), 0, BossBar.Color.YELLOW, BossBar.Overlay.NOTCHED_10);
        bars.put(goal.ref(), new Shown(goal, bar));
        render(goal, bar, 0);
        loadTotal(goal.ref());
      }
    }
  }

  /** Redraws a goal's bar after its total changed. */
  void update(ActivityRef ref, long total) {
    var shown = bars.get(ref);
    if (shown != null) {
      render(shown.goal(), shown.bar(), total);
    }
  }

  /**
   * Updates a goal's bar and shows it briefly to {@code players}, hiding it after a short pulse.
   */
  void pulse(ActivityRef ref, long total, Collection<? extends Player> players) {
    var shown = bars.get(ref);
    if (shown == null) {
      return;
    }
    render(shown.goal(), shown.bar(), total);
    for (var player : players) {
      var key = new PulseKey(player.getUniqueId(), ref);
      var previous = pulses.remove(key);
      if (previous != null) {
        previous.cancel();
      }
      tracker.show(player, shown.bar());
      var hide =
          runtime
              .scheduler()
              .runOnMainThreadLater(
                  PULSE_DURATION,
                  () -> {
                    pulses.remove(key);
                    var online = runtime.plugin().getServer().getPlayer(key.player());
                    if (online != null) {
                      tracker.hide(online, shown.bar());
                    }
                  });
      pulses.put(key, hide);
    }
  }

  /** Hides any active goal bars and cancels hide timers for a player who left. */
  void forget(Player player) {
    var id = player.getUniqueId();
    pulses
        .entrySet()
        .removeIf(entry -> {
          if (!entry.getKey().player().equals(id)) {
            return false;
          }
          entry.getValue().cancel();
          return true;
        });
    bars.values().forEach(shown -> tracker.hide(player, shown.bar()));
  }

  /** Hides and forgets every bar and cancels all pending hide timers. */
  void clear() {
    pulses.values().forEach(Cancellable::cancel);
    pulses.clear();
    var players = runtime.plugin().getServer().getOnlinePlayers();
    bars.values().forEach(shown -> players.forEach(player -> tracker.hide(player, shown.bar())));
    bars.clear();
  }

  private void cancelPulsesFor(ActivityRef ref) {
    pulses
        .entrySet()
        .removeIf(entry -> {
          if (!entry.getKey().ref().equals(ref)) {
            return false;
          }
          entry.getValue().cancel();
          return true;
        });
  }

  private void loadTotal(ActivityRef ref) {
    var _ =
        runtime
            .store()
            .total(ref)
            .whenCompleteAsync(
                (total, failure) -> {
                  if (failure != null) {
                    runtime.logger().error("Seasonal goal total could not be loaded", failure);
                  } else {
                    update(ref, total);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private static void render(SeasonalRuntime.Active<Activity.Goal> goal, BossBar bar, long total) {
    var activity = goal.activity();
    bar.name(
        Component.text(
            SeasonalCopy.goalBar(
                activity.name(),
                SeasonalText.number(total),
                SeasonalText.number(activity.target()),
                activity.howTo()),
            NamedTextColor.GOLD));
    bar.progress(GoalRules.progress(activity, total));
  }
}
