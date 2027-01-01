package com.shepherdjerred.thestorm.spells.adapter.paper;

import static com.shepherdjerred.thestorm.core.item.CustomItems.containsBoundFocus;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import io.papermc.paper.event.player.PlayerItemFrameChangeEvent;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.inventory.InventoryView;

/** Keeps bound foci in the player's inventory, including legacy foci in portable containers. */
record FocusRetention(SealedWorlds sealed) implements Listener {

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void click(InventoryClickEvent event) {
    if (movesFocus(event) && !permitted(event)) event.setCancelled(true);
  }

  private static boolean movesFocus(InventoryClickEvent event) {
    var inventory = event.getWhoClicked().getInventory();
    var held =
        switch (event.getClick()) {
          case NUMBER_KEY -> inventory.getItem(event.getHotbarButton());
          case SWAP_OFFHAND -> inventory.getItemInOffHand();
          default -> event.getCursor();
        };
    return containsBoundFocus(held) || containsBoundFocus(event.getCurrentItem());
  }

  private static boolean permitted(InventoryClickEvent event) {
    var view = event.getView();
    var slot = event.getRawSlot();
    var ownInventory = ownSlot(view, slot);
    return switch (event.getAction()) {
      case NOTHING -> true;
      // Also allow removing a focus someone stored before this guard existed.
      case PICKUP_ALL, PICKUP_SOME, PICKUP_HALF, PICKUP_ONE -> true;
      case PLACE_ALL, PLACE_SOME, PLACE_ONE, SWAP_WITH_CURSOR, HOTBAR_SWAP -> ownInventory;
      case MOVE_TO_OTHER_INVENTORY ->
          ownInventory
              ? view.getType() == InventoryType.CRAFTING
              : slot >= 0
                  && slot < view.getTopInventory().getSize()
                  && view.getBottomInventory().equals(event.getWhoClicked().getInventory());
      default -> false;
    };
  }

  private static boolean ownSlot(InventoryView view, int rawSlot) {
    return rawSlot >= 0 && view.getPlayer().getInventory().equals(view.getInventory(rawSlot));
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void drag(InventoryDragEvent event) {
    if (containsBoundFocus(event.getOldCursor())
        && event.getRawSlots().stream().anyMatch(raw -> !ownSlot(event.getView(), raw))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void drop(PlayerDropItemEvent event) {
    if (containsBoundFocus(event.getItemDrop().getItemStack())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void place(BlockPlaceEvent event) {
    if (containsBoundFocus(event.getItemInHand())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void frame(PlayerItemFrameChangeEvent event) {
    if (event.getAction() == PlayerItemFrameChangeEvent.ItemFrameChangeAction.PLACE
        && containsBoundFocus(event.getItemStack())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
  void death(PlayerDeathEvent event) {
    var player = event.getPlayer();
    if (event.getKeepInventory()
        || sealed.isSealed(player.getWorld())
        || sealed.sessions().occupied(player.getUniqueId())) return;
    var drops = event.getDrops().iterator();
    while (drops.hasNext()) {
      var stack = drops.next();
      if (containsBoundFocus(stack)) {
        event.getItemsToKeep().add(stack);
        drops.remove();
      }
    }
  }
}
