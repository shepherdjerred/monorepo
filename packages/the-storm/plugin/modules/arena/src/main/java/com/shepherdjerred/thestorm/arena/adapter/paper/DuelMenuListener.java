package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.shown;

import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/** Menu items never enter the player's inventory. Only the visible menu may accept input. */
record DuelMenuListener(PaperContext context) implements Listener {
  @EventHandler(priority = EventPriority.HIGHEST)
  void click(InventoryClickEvent event) {
    var menu = shown(event.getView());
    if (menu == null) return;
    var blocked = event.isCancelled();
    event.setCancelled(true);
    if (blocked || !(event.getWhoClicked() instanceof Player viewer)) return;
    var click = event.getClick();
    if (click != ClickType.LEFT && click != ClickType.RIGHT) return;
    var slot = event.getRawSlot();
    context
        .scheduler()
        .runOnMainThread(() -> {
          if (viewer.isOnline()
              && viewer.hasPermission(ArenaPermissions.PLAY)
              && shown(viewer.getOpenInventory()) == menu)
            menu.click(viewer, slot, click == ClickType.RIGHT);
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void drag(InventoryDragEvent event) {
    if (shown(event.getView()) != null) event.setCancelled(true);
  }
}
