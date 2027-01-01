package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/**
 * The kit layout editor's rules: items move only within the editor, never into or out of the
 * player's own inventory, and the Bomb Fuse never moves; on closing, where the items ended up is
 * saved as the player's layout for the kit, or left unsaved, with a word, when an item is missing.
 * Main thread only.
 */
final class KitLayoutListener implements Listener {

  private final Keys keys;
  private final Armory armory;

  KitLayoutListener(Keys keys, Armory armory) {
    this.keys = keys;
    this.armory = armory;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onClick(InventoryClickEvent event) {
    if (!(event.getView().getTopInventory().getHolder() instanceof KitLayoutMenu menu)) return;
    event.setCancelled(true);
    if (event.getWhoClicked() instanceof Player player
        && menu.owns(player)
        && event.getClick() == org.bukkit.event.inventory.ClickType.LEFT
        && player.getItemOnCursor().isEmpty()) {
      menu.select(event.getRawSlot());
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof KitLayoutMenu)
      event.setCancelled(true);
  }

  @EventHandler
  void onClose(InventoryCloseEvent event) {
    if (!(event.getInventory().getHolder() instanceof KitLayoutMenu menu)
        || !(event.getPlayer() instanceof Player player)) {
      return;
    }
    if (!menu.owns(player)) return;
    var layout = menu.read(keys);
    if (layout.isEmpty()) {
      Texts.error(player, SndCopy.kitMenuLayoutMissingItem(menu.kit().name()));
      return;
    }
    armory.saveLayout(
        player.getUniqueId(),
        menu.kit().id(),
        layout.orElseThrow(),
        saved -> {
          if (saved) {
            Texts.info(player, SndCopy.kitMenuLayoutSaved(menu.kit().name()));
          } else {
            Texts.error(player, SndCopy.kitMenuLayoutSaveFailed(menu.kit().name()));
          }
        });
  }
}
