package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.item.FieldGuideItems;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import io.papermc.paper.event.player.PlayerInsertLecternBookEvent;
import io.papermc.paper.event.player.PlayerItemFrameChangeEvent;
import java.util.Arrays;
import org.bukkit.Material;
import org.bukkit.block.Crafter;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.CraftItemEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.inventory.PrepareItemCraftEvent;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.PlayerInventory;

/** Personal field guides can be read, moved in player storage, or discarded. */
final class FieldGuideGuard implements Listener {
  private static final String DOCS = EssentialsCopy.docsLabel();

  /** Hotbar and main inventory, excluding armor and offhand. */
  private static final int STORAGE_SLOTS = 36;

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onClick(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) return;
    if (movesGuide(event, player.getInventory()) && !allowedClick(event)) {
      event.setCancelled(true);
    }
  }

  private static boolean movesGuide(InventoryClickEvent event, PlayerInventory inventory) {
    return FieldGuideItems.isGuide(event.getCurrentItem())
        || FieldGuideItems.isGuide(event.getCursor())
        || (event.getClick() == ClickType.NUMBER_KEY
            && FieldGuideItems.isGuide(inventory.getItem(event.getHotbarButton())))
        || (event.getClick() == ClickType.SWAP_OFFHAND
            && FieldGuideItems.isGuide(inventory.getItemInOffHand()));
  }

  private static boolean allowedClick(InventoryClickEvent event) {
    var view = event.getView();
    var storage = ownStorage(view, event.getRawSlot());
    return switch (event.getAction()) {
      case NOTHING, DROP_ALL_CURSOR, DROP_ONE_CURSOR, DROP_ALL_SLOT, DROP_ONE_SLOT -> true;
      case PICKUP_ALL,
          PICKUP_SOME,
          PICKUP_HALF,
          PICKUP_ONE,
          PLACE_ALL,
          PLACE_SOME,
          PLACE_ONE,
          SWAP_WITH_CURSOR ->
          storage;
      case HOTBAR_SWAP -> storage && event.getClick() == ClickType.NUMBER_KEY;
      case MOVE_TO_OTHER_INVENTORY ->
          storage && view.getTopInventory().getType() == InventoryType.CRAFTING;
      default -> false;
    };
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onDrag(InventoryDragEvent event) {
    if (FieldGuideItems.isGuide(event.getOldCursor())
        && event.getRawSlots().stream().anyMatch(raw -> !ownStorage(event.getView(), raw))) {
      event.setCancelled(true);
    }
  }

  private static boolean ownStorage(InventoryView view, int rawSlot) {
    return rawSlot >= 0
        && view.getBottomInventory().equals(view.getInventory(rawSlot))
        && view.convertSlot(rawSlot) < STORAGE_SLOTS;
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onSwapHands(PlayerSwapHandItemsEvent event) {
    if (FieldGuideItems.isGuide(event.getMainHandItem())
        || FieldGuideItems.isGuide(event.getOffHandItem())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void onPrepareCraft(PrepareItemCraftEvent event) {
    if (Arrays.stream(event.getInventory().getMatrix()).anyMatch(FieldGuideItems::isGuide)) {
      event.getInventory().setResult(null);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onCraft(CraftItemEvent event) {
    if (Arrays.stream(event.getInventory().getMatrix()).anyMatch(FieldGuideItems::isGuide)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onAutoCraft(CrafterCraftEvent event) {
    if (event.getBlock().getState() instanceof Crafter crafter
        && Arrays.stream(crafter.getInventory().getContents()).anyMatch(FieldGuideItems::isGuide)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onMachineMove(InventoryMoveItemEvent event) {
    if (FieldGuideItems.isGuide(event.getItem())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onLectern(PlayerInsertLecternBookEvent event) {
    if (FieldGuideItems.isGuide(event.getBook())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void onBookshelf(PlayerInteractEvent event) {
    if (event.getAction() != Action.RIGHT_CLICK_BLOCK
        || !FieldGuideItems.isGuide(event.getItem())) {
      return;
    }
    var block = event.getClickedBlock();
    if (block != null && block.getType() == Material.CHISELED_BOOKSHELF) {
      event.setUseInteractedBlock(Event.Result.DENY);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onFrame(PlayerItemFrameChangeEvent event) {
    if (event.getAction() == PlayerItemFrameChangeEvent.ItemFrameChangeAction.PLACE
        && FieldGuideItems.isGuide(event.getItemStack())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onStand(PlayerArmorStandManipulateEvent event) {
    if (FieldGuideItems.isGuide(event.getPlayerItem())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDrop(PlayerDropItemEvent event) {
    if (FieldGuideItems.isGuide(event.getItemDrop().getItemStack())) {
      Say.info(event.getPlayer(), DOCS, EssentialsCopy.docsDiscarded());
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onSpawn(ItemSpawnEvent event) {
    // Drop cancellation would restore the item. Cancel its spawn to discard it instead.
    if (FieldGuideItems.isGuide(event.getEntity().getItemStack())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDeath(PlayerDeathEvent event) {
    if (event.getKeepInventory()) return;
    var drops = event.getDrops().iterator();
    while (drops.hasNext()) {
      var stack = drops.next();
      if (FieldGuideItems.isGuide(stack)) {
        event.getItemsToKeep().add(stack);
        drops.remove();
      }
    }
  }
}
