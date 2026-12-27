package com.shepherdjerred.thestorm.arena.adapter.paper;

import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityResurrectEvent;

/**
 * Lets a fighter's totem work from anywhere in their inventory. Vanilla only uses a held totem, and
 * arena totems are handed out mid-fight.
 */
final class ArenaTotems implements Listener {

  private final Arenas arenas;

  ArenaTotems(Arenas arenas) {
    this.arenas = arenas;
  }

  /** Paper cancels this event up front when no totem is held; allowing it revives the player. */
  @EventHandler
  void onResurrect(EntityResurrectEvent event) {
    if (!event.isCancelled() || !(event.getEntity() instanceof Player player)) {
      return;
    }
    var id = player.getUniqueId();
    if (arenas.of(id).filter(runner -> runner.isFighter(id)).isEmpty()) {
      return;
    }
    var inventory = player.getInventory();
    var slot = inventory.first(Material.TOTEM_OF_UNDYING);
    if (slot < 0) {
      return;
    }
    var totem = inventory.getItem(slot);
    if (totem != null) {
      totem.subtract(1);
      event.setCancelled(false);
    }
  }
}
