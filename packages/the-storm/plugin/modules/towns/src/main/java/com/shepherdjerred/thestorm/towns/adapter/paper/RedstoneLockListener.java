package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.TransferAlerts;
import java.util.Locale;
import java.util.function.Consumer;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.block.Block;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Stops redstone running a locked machine whose lock does not allow it, logs and counts the refusal
 * once per site window, and tells the owner. Pre-existing wiring and piston-moved power sources
 * cannot bypass a machine's lock option.
 */
final class RedstoneLockListener implements Listener {

  /** Every refusal shares one alert, so a farm of machines sends one line, not dozens. */
  private static final String SITE = "redstone";

  private final LockGuard locks;
  private final LockListener.Alerting alerting;
  private final Consumer<String> log;
  private final LockTrace trace = new LockTrace();
  private final TransferAlerts alerts = new TransferAlerts(TransferAlerts.COOLDOWN_MILLIS);

  RedstoneLockListener(LockGuard locks, LockListener.Alerting alerting, ComponentLogger logger) {
    this(locks, alerting, logger::info);
  }

  RedstoneLockListener(LockGuard locks, LockListener.Alerting alerting, Consumer<String> log) {
    this.locks = locks;
    this.alerting = alerting;
    this.log = log;
  }

  LockGuard locks() {
    return locks;
  }

  LockListener.Alerting alerting() {
    return alerting;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDispense(BlockDispenseEvent event) {
    if (!check(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCrafterCraft(CrafterCraftEvent event) {
    if (!check(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW)
  void onQuit(PlayerQuitEvent event) {
    alerts.forget(event.getPlayer().getUniqueId());
  }

  private boolean check(Block machine) {
    var site = spot(machine);
    var refusal = locks.automationRefusal(machine);
    if (refusal.isEmpty()) {
      trace.allowed(site);
      return true;
    }
    var why = refusal.orElseThrow();
    locks.counts().redstoneRefused(site, why, machine.getType(), locks.landAt(machine));
    var reason = LockTrace.reason(why);
    var line = LockTrace.redstone(site, machine.getType().name(), reason);
    trace.moveOnce(site, line, reason).ifPresent(log);
    tellOwners(machine);
    return false;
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
