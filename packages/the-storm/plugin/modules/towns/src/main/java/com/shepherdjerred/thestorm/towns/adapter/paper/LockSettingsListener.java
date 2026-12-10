package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import java.util.Optional;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/**
 * Lock settings inventories never transfer items, including shift-clicks in the player's own
 * inventory. A click on a switch changes that setting on the main thread and draws the menu again.
 */
final class LockSettingsListener implements Listener {

  private final LockService service;
  private final LockFriends friends;
  private final Scheduler scheduler;
  private final LookedAtLock lookedAt;

  LockSettingsListener(
      LockService service, LockFriends friends, Scheduler scheduler, LookedAtLock lookedAt) {
    this.service = service;
    this.friends = friends;
    this.scheduler = scheduler;
    this.lookedAt = lookedAt;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onClick(InventoryClickEvent event) {
    if (!(event.getView().getTopInventory().getHolder() instanceof LockSettingsMenu menu)) {
      return;
    }
    event.setCancelled(true);
    if (event.getWhoClicked() instanceof Player player
        && event.getRawSlot() >= 0
        && event.getRawSlot() < LockSettingsMenu.SIZE) {
      var slot = event.getRawSlot();
      scheduler.runOnMainThread(() -> toggle(player, menu, slot));
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof LockSettingsMenu) {
      event.setCancelled(true);
    }
  }

  private void toggle(Player player, LockSettingsMenu menu, int slot) {
    var mode = LockSettingsMenu.modeAt(slot);
    if (mode.isEmpty()) {
      return;
    }
    var id = player.getUniqueId();
    // Persist copies the lock the player looks at when it turns on; a menu does not move their
    // view.
    var turningPersistOn =
        mode.get() == LockModes.Mode.PERSIST && !service.modes().get(id).persist();
    var next =
        service.toggleMode(
            id, mode.get(), turningPersistOn ? lookedAt.of(player) : Optional.empty());
    menu.render(new LockSettingsMenu.View(next, friends.count(player.getUniqueId())));
  }
}
