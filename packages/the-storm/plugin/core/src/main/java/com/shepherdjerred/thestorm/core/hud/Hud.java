package com.shepherdjerred.thestorm.core.hud;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import java.time.Duration;
import java.time.InstantSource;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.event.EventHandler;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/** Shared Paper HUD and its player preferences. Modules use it on the main thread. */
public final class Hud implements Listener, AutoCloseable {
  private static final Duration TICK = Duration.ofMillis(250);

  private final Plugin plugin;
  private final Scheduler scheduler;
  private final HudPreferences preferences;
  private final ActionBarChannel actionBars;
  private final SidebarSlots sidebars;
  private final BossBarTracker bossBars;
  private @Nullable Cancellable tick;

  public Hud(Plugin plugin, Scheduler scheduler, InstantSource clock, StormDatabase database) {
    this.plugin = plugin;
    this.scheduler = scheduler;
    preferences = new HudPreferences(database, scheduler.mainThread(), this::refresh);
    actionBars =
        new ActionBarChannel(
            clock, player -> preferences.enabled(player, HudPreferences.Key.COMBAT_BAR));
    sidebars =
        new SidebarSlots(player -> preferences.enabled(player, HudPreferences.Key.QUEST_SIDEBAR));
    bossBars =
        new BossBarTracker(player -> preferences.enabled(player, HudPreferences.Key.BOSS_BARS));
  }

  public void start() {
    if (tick != null) throw new IllegalStateException("HUD is already started");
    plugin.getServer().getPluginManager().registerEvents(this, plugin);
    tick = scheduler.repeatOnMainThread(TICK, TICK, actionBars::tick);
    var _ =
        preferences
            .load()
            .whenCompleteAsync(
                (_, failure) -> {
                  if (failure != null) {
                    plugin
                        .getComponentLogger()
                        .error("Could not load player HUD preferences", failure);
                  }
                },
                scheduler.mainThread());
  }

  /** Exposes the HUD preferences when the Settings module is enabled. */
  public void bind(SettingsRegistry settings) {
    preferences.bind(settings);
  }

  public ActionBarChannel actionBars() {
    return actionBars;
  }

  public SidebarSlots sidebars() {
    return sidebars;
  }

  public BossBarTracker bossBars() {
    return bossBars;
  }

  /** Whether to play a personal HUD cue. World and game audio use their own volume controls. */
  public boolean sounds(UUID player) {
    return preferences.enabled(player, HudPreferences.Key.SOUNDS);
  }

  public CompletableFuture<Void> reset(UUID player) {
    return preferences.reset(player);
  }

  @EventHandler
  public void quit(PlayerQuitEvent event) {
    var player = event.getPlayer().getUniqueId();
    actionBars.forget(player);
    sidebars.forget(player);
    bossBars.forget(player);
  }

  @Override
  public void close() {
    if (tick != null) {
      tick.cancel();
      tick = null;
    }
    HandlerList.unregisterAll(this);
    actionBars.close();
    sidebars.close();
    bossBars.close();
  }

  private void refresh(UUID player) {
    actionBars.refresh(player);
    sidebars.refresh(player);
    bossBars.refresh(player);
  }
}
