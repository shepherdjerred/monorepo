package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.NetherOrigins;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.WorldCopy;
import io.papermc.paper.event.entity.EntityPortalReadyEvent;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.PortalType;
import org.bukkit.World;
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
 * The shared Nether leads each traveller back to their own survival overworld: the one a portal or
 * pearl took them out of or, after a command, arena or other plugin trip, the one they spent the
 * most time in recently. The End keeps its vanilla exit to the main spawn, where teleports are
 * free.
 */
public final class NetherReturns implements Listener {

  private static final NamespacedKey NETHER = NamespacedKey.minecraft("the_nether");
  private static final NamespacedKey OVERWORLD = NamespacedKey.minecraft("overworld");
  private static final Set<TeleportCause> VANILLA =
      Set.of(TeleportCause.NETHER_PORTAL, TeleportCause.ENDER_PEARL);

  private final WildWorlds worlds;
  private final WorldTime time;

  /** The survival overworld each player's latest vanilla teleport started in. */
  private final Map<UUID, String> crossings = new HashMap<>();

  public NetherReturns(WildWorlds worlds, WorldTime time) {
    this.worlds = worlds;
    this.time = time;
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
    if (world == null
        || worlds.named(world.getName()).isEmpty()
        || !VANILLA.contains(event.getCause())) {
      return;
    }
    crossings.put(id, world.getName());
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
    var origin = from.equals(crossing) ? from : time.mostRecent(player);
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
    var traveller = traveller(event.getEntity());
    if (event.getPortalType() != PortalType.NETHER
        || traveller == null
        || !NETHER.equals(event.getEntity().getWorld().getKey())
        || target == null
        || !OVERWORLD.equals(target.getKey())) return;
    var destination = returnWorld(traveller);
    if (destination.isEmpty()) {
      event.setCancelled(true);
      traveller.sendMessage(Component.text(WorldCopy.netherReturnUnavailable()));
      return;
    }
    event.setTargetWorld(destination.orElseThrow());
  }

  private Optional<World> returnWorld(Player player) {
    var origin = NetherOrigins.of(player).orElseGet(() -> time.mostRecent(player));
    return worlds.named(origin).map(world -> player.getServer().getWorld(world.name()));
  }

  private static @Nullable Player traveller(Entity entity) {
    if (entity instanceof Player player) return player;
    return entity instanceof EnderPearl pearl && pearl.getShooter() instanceof Player thrower
        ? thrower
        : null;
  }
}
