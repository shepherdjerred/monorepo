package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.NetherOrigins;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.WorldCopy;
import io.papermc.paper.event.entity.EntityPortalReadyEvent;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.PortalType;
import org.bukkit.entity.EnderPearl;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * The shared Nether uses links learned from completed arrivals. Player history resolves ties and
 * gives unlinked portals their usual return world. The End keeps its vanilla exit.
 */
public final class NetherReturns implements Listener {

  private static final NamespacedKey NETHER = NamespacedKey.minecraft("the_nether");
  private static final NamespacedKey OVERWORLD = NamespacedKey.minecraft("overworld");
  private final WildWorlds worlds;
  private final WorldTime time;
  private final WorldEntry entry;

  /** The survival overworld each player's latest vanilla teleport started in. */
  private final Map<UUID, Crossing> crossings = new HashMap<>();

  private record Crossing(String world, TeleportCause cause) {}

  public NetherReturns(WildWorlds worlds, WorldTime time, WorldEntry entry) {
    this.worlds = worlds;
    this.time = time;
    this.entry = entry;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onTeleport(PlayerTeleportEvent event) {
    depart(event);
  }

  /** Portal trips fire their own event, which teleport listeners do not receive. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onPortal(PlayerPortalEvent event) {
    depart(event);
  }

  private void depart(PlayerTeleportEvent event) {
    var id = event.getPlayer().getUniqueId();
    crossings.remove(id);
    var world = event.getFrom().getWorld();
    var destination = event.getTo();
    var cause = event.getCause();
    if (world == null
        || destination == null
        || !NETHER.equals(destination.getWorld().getKey())
        || worlds.named(world.getName()).isEmpty()
        || (cause != TeleportCause.NETHER_PORTAL && cause != TeleportCause.ENDER_PEARL)) {
      return;
    }
    crossings.put(id, new Crossing(world.getName(), cause));
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    crossings.remove(event.getPlayer().getUniqueId());
  }

  /** Record completed world changes so a denied or failed trip cannot change the return route. */
  @EventHandler(priority = EventPriority.MONITOR)
  public void onWorldChange(PlayerChangedWorldEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    var crossing = crossings.remove(player.getUniqueId());
    var data = player.getPersistentDataContainer();
    if (!NETHER.equals(player.getWorld().getKey())) {
      data.remove(NetherOrigins.KEY);
      return;
    }
    var from = event.getFrom().getName();
    var origin = time.mostRecent(player);
    if (crossing != null && from.equals(crossing.world())) {
      origin = from;
      if (crossing.cause() == TeleportCause.NETHER_PORTAL) NetherPortalLinks.remember(player, from);
    }
    data.set(NetherOrigins.KEY, PersistentDataType.STRING, origin);
  }

  /**
   * Paper applies scaling, borders and portal search after this destination-world event. A pearl
   * flies through ahead of its thrower and takes them along when it lands, so it follows their
   * route.
   */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPortalReady(EntityPortalReadyEvent event) {
    var target = event.getTargetWorld();
    var entity = event.getEntity();
    if (event.getPortalType() != PortalType.NETHER
        || !NETHER.equals(entity.getWorld().getKey())
        || target == null
        || !OVERWORLD.equals(target.getKey())) return;
    var traveller = traveller(entity);
    var preferred = traveller == null ? target.getName() : returnWorld(traveller);
    var linked = NetherPortalLinks.worlds(entity);
    var destination =
        worlds.worlds().stream()
            .map(world -> world.name())
            .filter(linked::contains)
            .filter(name -> entity.getServer().getWorld(name) != null)
            .filter(name -> admits(traveller, name))
            .toList();
    if (!destination.isEmpty()) {
      var selected = destination.contains(preferred) ? preferred : destination.getFirst();
      event.setTargetWorld(entity.getServer().getWorld(selected));
      return;
    }
    if (traveller == null) return;
    var playerWorld =
        worlds.named(preferred).map(world -> entity.getServer().getWorld(world.name()));
    if (playerWorld.isEmpty()) {
      event.setCancelled(true);
      traveller.sendMessage(Component.text(WorldCopy.netherReturnUnavailable()));
      return;
    }
    // A world this player may no longer enter leaves the portal's own overworld in place.
    var world = playerWorld.orElseThrow();
    if (admits(traveller, world.getName())) event.setTargetWorld(world);
  }

  private boolean admits(@Nullable Player traveller, String world) {
    return traveller == null || entry.refusal(traveller.getName(), world).isEmpty();
  }

  private String returnWorld(Player player) {
    return NetherOrigins.of(player).orElseGet(() -> time.mostRecent(player));
  }

  private static @Nullable Player traveller(Entity entity) {
    if (entity instanceof Player player) return player;
    return entity instanceof EnderPearl pearl && pearl.getShooter() instanceof Player thrower
        ? thrower
        : null;
  }
}
