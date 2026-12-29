package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Keeps the tab frame and server links current. PacketEvents owns the separate host row. */
public final class ClientTabList implements Listener {

  private static final Duration PERIOD = Duration.ofSeconds(2);

  public record Sources(
      SeasonalPresence seasonal,
      Optional<ForumPaper> forum,
      Supplier<Optional<Component>> updateTab) {}

  private final ModuleContext context;
  private final ManagedGameplay gameplay;
  private final TabFrame frame;
  private final Sources sources;
  private final ClientServerLinks links;

  private ClientTabList(ModuleContext context, TabFrame frame, Sources sources) {
    this.context = context;
    this.gameplay = context.services().require(ManagedGameplay.class);
    this.frame = frame;
    this.sources = sources;
    this.links =
        new ClientServerLinks(
            gameplay, context.services(), () -> sources.forum().flatMap(ForumPaper::announcement));
  }

  public static Cancellable start(ModuleContext context, TabFrame frame, Sources sources) {
    var tabs = new ClientTabList(context, frame, sources);
    var plugin = context.plugin();
    var manager = plugin.getServer().getPluginManager();
    manager.registerEvents(tabs, plugin);
    manager.registerEvents(tabs.links, plugin);
    return context.scheduler().repeatOnMainThread(PERIOD, PERIOD, tabs::refresh);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    context.scheduler().runOnMainThread(this::refresh);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    context.scheduler().runOnMainThread(this::refresh);
  }

  private void refresh() {
    var season = sources.seasonal().current();
    var update = sources.updateTab().get();
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      if (!Humans.isHuman(player)) continue;
      links.refresh(player, gameplay.clientSurfacesEnabled(player.getUniqueId()));
      frame.show(player, season, update);
    }
  }
}
