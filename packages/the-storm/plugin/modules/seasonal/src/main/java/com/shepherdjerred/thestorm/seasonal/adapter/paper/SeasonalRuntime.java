package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.List;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/** What every seasonal adapter shares. Main thread unless a method says otherwise. */
record SeasonalRuntime(
    Plugin plugin,
    SeasonalConfig config,
    SeasonalCalendar calendar,
    LiveSwitch live,
    SeasonalStore store,
    Scheduler scheduler,
    InstantSource time,
    RandomGenerator random,
    ComponentLogger logger,
    SealedWorlds sealed,
    ProductAnalytics analytics) {

  /** Only the player's ordinary survival body may contribute or receive inventory rewards. */
  boolean eligible(Player player) {
    return player.getGameMode() == GameMode.SURVIVAL
        && !sealed.isSealed(player.getWorld())
        && !sealed.sessions().occupied(player.getUniqueId());
  }

  LocalDate today() {
    return calendar.today();
  }

  /** The events running today; empty while the kill switch is off. */
  List<SeasonalConfig.Running> running() {
    return calendar.active(today());
  }

  /** Every running activity of one kind with its key. */
  <A extends Activity> List<Active<A>> active(Class<A> kind) {
    return running().stream()
        .flatMap(running ->
            running.event().activities(kind).stream()
                .map(activity ->
                    new Active<>(
                        running, activity, ActivityRef.of(running.occurrence(), activity))))
        .toList();
  }

  /** A running activity, its event occurrence and its storage key. */
  record Active<A extends Activity>(SeasonalConfig.Running running, A activity, ActivityRef ref) {
    String title() {
      return running.event().title();
    }
  }
}
