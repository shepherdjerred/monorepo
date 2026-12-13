package com.shepherdjerred.thestorm.core.livemap;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import de.bluecolored.bluemap.api.BlueMapAPI;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/** Applies stored LiveMap visibility before publishing a joining player's position. */
public final class LiveMapVisibility implements Listener {
  private final ModuleContext context;
  private final Predicate<UUID> visible;
  private boolean stopped;

  private LiveMapVisibility(ModuleContext context, Predicate<UUID> visible) {
    this.context = context;
    this.visible = visible;
  }

  public static void set(ModuleContext context, UUID player, boolean visible) {
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") != null) {
      BlueMapAPI.getInstance()
          .ifPresent(api -> api.getWebApp().setPlayerVisibility(player, visible));
    }
  }

  public static Cancellable observe(ModuleContext context, Predicate<UUID> visible) {
    var server = context.plugin().getServer();
    var plugins = server.getPluginManager();
    if (plugins.getPlugin("BlueMap") == null) return () -> {};
    var listener = new LiveMapVisibility(context, visible);
    plugins.registerEvents(listener, context.plugin());
    Consumer<BlueMapAPI> enabled =
        ignored ->
            context
                .scheduler()
                .runOnMainThread(() -> {
                  if (!listener.stopped)
                    server
                        .getOnlinePlayers()
                        .forEach(player -> listener.apply(player.getUniqueId()));
                });
    BlueMapAPI.onEnable(enabled);
    return () -> {
      listener.stopped = true;
      BlueMapAPI.unregisterListener(enabled);
      HandlerList.unregisterAll(listener);
    };
  }

  @EventHandler(priority = EventPriority.LOWEST)
  public void join(PlayerJoinEvent event) {
    apply(event.getPlayer().getUniqueId());
  }

  private void apply(UUID player) {
    set(context, player, visible.test(player));
  }
}
