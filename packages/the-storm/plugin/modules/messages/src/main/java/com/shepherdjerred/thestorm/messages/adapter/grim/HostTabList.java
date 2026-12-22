package com.shepherdjerred.thestorm.messages.adapter.grim;

import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.protocol.player.GameMode;
import ac.grim.grimac.shaded.packetevents.protocol.player.TextureProperty;
import ac.grim.grimac.shaded.packetevents.protocol.player.UserProfile;
import ac.grim.grimac.shaded.packetevents.wrapper.play.server.WrapperPlayServerPlayerInfoRemove;
import ac.grim.grimac.shaded.packetevents.wrapper.play.server.WrapperPlayServerPlayerInfoUpdate;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.time.Duration;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/**
 * Projects the active {@link HostPresence} into every human player's tab list using GrimAC's
 * PacketEvents transport so the host appears authentically online with their Mojang skin and
 * realistic latency without spawning any world entity.
 */
public final class HostTabList implements Listener {

  private static final Duration JOIN_SYNC_DELAY = Duration.ofMillis(50);

  private static final EnumSet<WrapperPlayServerPlayerInfoUpdate.Action> ADD_ACTIONS =
      EnumSet.of(
          WrapperPlayServerPlayerInfoUpdate.Action.ADD_PLAYER,
          WrapperPlayServerPlayerInfoUpdate.Action.UPDATE_GAME_MODE,
          WrapperPlayServerPlayerInfoUpdate.Action.UPDATE_LISTED,
          WrapperPlayServerPlayerInfoUpdate.Action.UPDATE_LATENCY,
          WrapperPlayServerPlayerInfoUpdate.Action.UPDATE_HAT);

  private final Server server;
  private final Scheduler scheduler;
  private final Runnable unsubscribe;
  private HostPresence.@Nullable Identity shown;

  private HostTabList(Plugin plugin, Scheduler scheduler, HostPresence hostPresence) {
    this.server = plugin.getServer();
    this.scheduler = scheduler;
    this.unsubscribe =
        hostPresence.subscribe(state -> {
          // Discord deactivates the host during plugin shutdown, before this projection closes.
          if (plugin.isEnabled()) scheduler.runOnMainThread(() -> sync(state));
        });
    server.getPluginManager().registerEvents(this, plugin);
    hostPresence.active().ifPresent(identity -> sync(Optional.of(identity)));
  }

  /** Registers the tab-list projector and returns a teardown handle. */
  public static Runnable register(Plugin plugin, Scheduler scheduler, HostPresence hostPresence) {
    var tabList = new HostTabList(plugin, scheduler, hostPresence);
    return tabList::close;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    scheduler.runOnMainThreadLater(
        JOIN_SYNC_DELAY,
        () -> {
          var current = shown;
          if (current == null
              || !player.isOnline()
              || player.getUniqueId().equals(current.uuid())
              || server.getPlayer(current.uuid()) != null) {
            return;
          }
          sendAdd(player, current);
        });
  }

  private void sync(Optional<HostPresence.Identity> next) {
    var previous = shown;
    if (next.isPresent()) {
      var identity = next.orElseThrow();
      if (previous != null
          && !previous.uuid().equals(identity.uuid())
          && server.getPlayer(previous.uuid()) == null) {
        broadcastRemove(previous.uuid());
      }
      shown = identity;
      if (server.getPlayer(identity.uuid()) == null) {
        broadcastAdd(identity);
      }
      return;
    }
    shown = null;
    if (previous != null && server.getPlayer(previous.uuid()) == null) {
      broadcastRemove(previous.uuid());
    }
  }

  private void close() {
    unsubscribe.run();
    HandlerList.unregisterAll(this);
    var previous = shown;
    shown = null;
    if (previous != null && server.getPlayer(previous.uuid()) == null) {
      broadcastRemove(previous.uuid());
    }
  }

  private void broadcastAdd(HostPresence.Identity identity) {
    var packet = addPacket(identity);
    for (var viewer : server.getOnlinePlayers()) {
      if (Humans.isHuman(viewer) && !viewer.getUniqueId().equals(identity.uuid())) {
        sendPacket(viewer, packet);
      }
    }
  }

  private void broadcastRemove(UUID hostUuid) {
    var packet = new WrapperPlayServerPlayerInfoRemove(hostUuid);
    for (var viewer : server.getOnlinePlayers()) {
      if (Humans.isHuman(viewer) && !viewer.getUniqueId().equals(hostUuid)) {
        sendPacket(viewer, packet);
      }
    }
  }

  private void sendAdd(Player viewer, HostPresence.Identity identity) {
    sendPacket(viewer, addPacket(identity));
  }

  private static WrapperPlayServerPlayerInfoUpdate addPacket(HostPresence.Identity identity) {
    List<TextureProperty> textures =
        identity
            .skin()
            .map(skin -> List.of(new TextureProperty("textures", skin.value(), skin.signature())))
            .orElseGet(List::of);
    var profile = new UserProfile(identity.uuid(), identity.name(), textures);
    var info =
        new WrapperPlayServerPlayerInfoUpdate.PlayerInfo(
            profile, true, identity.latencyMs(), GameMode.SURVIVAL, null, null, 0, true);
    return new WrapperPlayServerPlayerInfoUpdate(ADD_ACTIONS, info);
  }

  private static void sendPacket(
      Player viewer, ac.grim.grimac.shaded.packetevents.wrapper.PacketWrapper<?> packet) {
    var api = PacketEvents.getAPI();
    if (api == null) return;
    var manager = api.getPlayerManager();
    if (manager.getUser(viewer) == null) return;
    manager.sendPacket(viewer, packet);
  }
}
