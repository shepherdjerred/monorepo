package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.BossBarTracker;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.GoalRules;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.HashMap;
import java.util.Map;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * One boss bar per running community goal, shown to every online player. Bars change only when a
 * contribution batch is saved or the set of running goals changes; there is no refresh timer.
 */
final class GoalBars {

  private final SeasonalRuntime runtime;
  private final BossBarTracker tracker;
  private final Map<ActivityRef, Shown> bars = new HashMap<>();

  private record Shown(SeasonalRuntime.Active<Activity.Goal> goal, BossBar bar) {}

  GoalBars(SeasonalRuntime runtime, BossBarTracker tracker) {
    this.runtime = runtime;
    this.tracker = tracker;
  }

  /** Matches the bars to today's running goals and shows them to everyone online. */
  void reconcile() {
    var running = new HashMap<ActivityRef, SeasonalRuntime.Active<Activity.Goal>>();
    runtime.active(Activity.Goal.class).forEach(goal -> running.put(goal.ref(), goal));
    var players = runtime.plugin().getServer().getOnlinePlayers();
    bars.entrySet()
        .removeIf(entry -> {
          if (running.containsKey(entry.getKey())) {
            return false;
          }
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
    players.forEach(this::show);
  }

  /** Shows the running goals' bars to a player who just joined. */
  void show(Player player) {
    bars.values().forEach(shown -> tracker.show(player, shown.bar()));
  }

  /** Redraws a goal's bar after its total changed. */
  void update(ActivityRef ref, long total) {
    var shown = bars.get(ref);
    if (shown != null) {
      render(shown.goal(), shown.bar(), total);
    }
  }

  /** Hides and forgets every bar. */
  void clear() {
    var players = runtime.plugin().getServer().getOnlinePlayers();
    bars.values().forEach(shown -> players.forEach(player -> tracker.hide(player, shown.bar())));
    bars.clear();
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
