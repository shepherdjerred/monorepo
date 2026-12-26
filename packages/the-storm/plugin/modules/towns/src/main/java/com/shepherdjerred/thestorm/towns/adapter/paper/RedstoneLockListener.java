package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.TransferAlerts;
import java.util.Locale;
import org.bukkit.block.Block;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Stops redstone running a locked machine whose lock does not allow it, and tells the owner.
 * Pre-existing wiring and piston-moved power sources cannot bypass a machine's lock option.
 */
final class RedstoneLockListener implements Listener {

  /** Every refusal shares one alert, so a farm of machines sends one line, not dozens. */
  private static final String SITE = "redstone";

  private final LockGuard locks;
  private final LockListener.Alerting alerting;
  private final TransferAlerts alerts = new TransferAlerts(TransferAlerts.COOLDOWN_MILLIS);

  RedstoneLockListener(LockGuard locks, LockListener.Alerting alerting) {
    this.locks = locks;
    this.alerting = alerting;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDispense(BlockDispenseEvent event) {
    if (!locks.mayAutomate(event.getBlock())) {
      event.setCancelled(true);
      tellOwners(event.getBlock());
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCrafterCraft(CrafterCraftEvent event) {
    if (!locks.mayAutomate(event.getBlock())) {
      event.setCancelled(true);
      tellOwners(event.getBlock());
    }
  }

  @EventHandler(priority = EventPriority.LOW)
  void onQuit(PlayerQuitEvent event) {
    alerts.forget(event.getPlayer().getUniqueId());
  }

  /** Tells each online owner of {@code machine} what stopped it, and how to allow redstone. */
  private void tellOwners(Block machine) {
    var lock = locks.lockOf(machine);
    if (lock == null) {
      return;
    }
    var now = alerting.time().millis();
    for (var owner : lock.owners()) {
      var player = alerting.server().getPlayer(owner);
      if (player != null && player.isOnline() && alerts.shouldTell(owner, SITE, now)) {
        player.sendMessage(LockHints.redstoneBlocked(name(machine), spot(machine)));
      }
    }
  }

  private static String name(Block machine) {
    return machine.getType().name().toLowerCase(Locale.ROOT).replace('_', ' ');
  }

  private static String spot(Block machine) {
    return String.join(
        " ",
        machine.getWorld().getName(),
        Integer.toString(machine.getX()),
        Integer.toString(machine.getY()),
        Integer.toString(machine.getZ()));
  }
}
