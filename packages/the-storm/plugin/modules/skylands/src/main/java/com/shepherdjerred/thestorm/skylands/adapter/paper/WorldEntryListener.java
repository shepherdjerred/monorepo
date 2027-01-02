package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import io.papermc.paper.event.player.AsyncPlayerSpawnLocationEvent;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Applies {@link WorldEntry} to every way into a world that no travel feature asks about: spells,
 * portals, pearls, quests, spectating, vanilla and Multiverse commands, respawning and logging in.
 */
public final class WorldEntryListener implements Listener {
  private final WorldEntry entry;
  private final SealedWorlds sealed;
  private final BiConsumer<Player, Location> mover;

  /**
   * Applies the rules in {@code entry}.
   *
   * @param mover moves a player who may not stay
   */
  public WorldEntryListener(
      WorldEntry entry, SealedWorlds sealed, BiConsumer<Player, Location> mover) {
    this.entry = entry;
    this.sealed = sealed;
    this.mover = mover;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void teleport(PlayerTeleportEvent event) {
    enter(event);
  }

  /** Paper gives portals their own handler list, so the teleport handler never sees them. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void portal(PlayerPortalEvent event) {
    enter(event);
  }

  private void enter(PlayerTeleportEvent event) {
    var player = event.getPlayer();
    var from = event.getFrom().getWorld();
    var to = event.getTo().getWorld();
    if (to == null || to.equals(from) || !Humans.isHuman(player)) return;
    var refusal = entry.refusal(player, to.getName());
    if (refusal.isEmpty()) return;
    tell(player, refusal.orElseThrow().message());
    // A match that ends puts its players back where they came from, and then their items, whether
    // or not the move worked. Cancelling would leave them in the match world with those items.
    var refuge = entry.refuge();
    if (from != null && sealed.isSealed(from) && refuge.isPresent()) {
      event.setTo(refuge.orElseThrow());
      return;
    }
    event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void respawn(PlayerRespawnEvent event) {
    var world = event.getRespawnLocation().getWorld();
    if (world == null || entry.refusal(event.getPlayer(), world.getName()).isEmpty()) {
      return;
    }
    entry.refuge().ifPresent(event::setRespawnLocation);
  }

  /** A player who logged out inside and has lost access since. Runs off the main thread. */
  @EventHandler(priority = EventPriority.HIGHEST)
  void login(AsyncPlayerSpawnLocationEvent event) {
    var profile = event.getConnection().getProfile();
    var id = profile.getId();
    var name = profile.getName();
    var world = event.getSpawnLocation().getWorld();
    if (id == null || name == null || world == null) return;
    var refusal = entry.refusal(new WorldEntry.Visitor(id, name), world.getName());
    if (refusal.filter(WorldEntry.Refusal::settled).isEmpty()) return;
    entry.refuge().ifPresent(event::setSpawnLocation);
  }

  /** Sends out every player who is in a world they may no longer be in. Main thread only. */
  public void sendOut(Server server) {
    for (var player : server.getOnlinePlayers()) {
      if (player.isDead() || !Humans.isHuman(player)) continue;
      var refusal =
          entry.refusal(player, player.getWorld().getName()).filter(WorldEntry.Refusal::settled);
      var refuge = entry.refuge();
      if (refusal.isEmpty() || refuge.isEmpty()) continue;
      player.leaveVehicle();
      mover.accept(player, refuge.orElseThrow());
      tell(player, refusal.orElseThrow().message());
    }
  }

  private static void tell(Player player, Component message) {
    player.sendMessage(HouseStyle.error(SkylandsCopy.label(), message));
  }
}
