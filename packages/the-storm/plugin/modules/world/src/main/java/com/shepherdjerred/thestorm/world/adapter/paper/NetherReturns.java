package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.NetherOrigins;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.WorldCopy;
import io.papermc.paper.event.entity.EntityPortalReadyEvent;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.PortalType;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.persistence.PersistentDataType;

/** The shared Nether returns each traveller to their own survival overworld. */
public final class NetherReturns implements Listener {

  private static final NamespacedKey NETHER = NamespacedKey.minecraft("the_nether");
  private static final NamespacedKey OVERWORLD = NamespacedKey.minecraft("overworld");
  private static final NamespacedKey ORIGIN = NetherOrigins.KEY;
  private final WildWorlds worlds;

  public NetherReturns(WildWorlds worlds) {
    this.worlds = worlds;
  }

  /** Record completed world changes so a denied or failed trip cannot change the return route. */
  @EventHandler(priority = EventPriority.MONITOR)
  public void onWorldChange(PlayerChangedWorldEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    var from = event.getFrom();
    var data = player.getPersistentDataContainer();
    if (NETHER.equals(player.getWorld().getKey()) && worlds.named(from.getName()).isPresent()) {
      data.set(ORIGIN, PersistentDataType.STRING, from.getName());
    } else {
      data.remove(ORIGIN);
    }
  }

  /** Paper applies scaling, borders and portal search after this destination-world event. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPortalReady(EntityPortalReadyEvent event) {
    var target = event.getTargetWorld();
    if (event.getPortalType() != PortalType.NETHER
        || !(event.getEntity() instanceof Player player)
        || !NETHER.equals(player.getWorld().getKey())
        || target == null
        || !OVERWORLD.equals(target.getKey())) return;
    var origin = player.getPersistentDataContainer().get(ORIGIN, PersistentDataType.STRING);
    if (origin == null) return;
    var destination = player.getServer().getWorld(origin);
    if (destination == null || worlds.named(origin).isEmpty()) {
      event.setCancelled(true);
      player.sendMessage(Component.text(WorldCopy.netherReturnUnavailable()));
      return;
    }
    event.setTargetWorld(destination);
  }
}
