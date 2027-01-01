package com.shepherdjerred.thestorm.core.item;

import com.destroystokyo.paper.event.inventory.PrepareResultEvent;
import io.papermc.paper.event.block.BlockPreDispenseEvent;
import java.util.Arrays;
import org.bukkit.GameMode;
import org.bukkit.block.Crafter;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockCookEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.enchantment.EnchantItemEvent;
import org.bukkit.event.inventory.BrewEvent;
import org.bukkit.event.inventory.BrewingStandFuelEvent;
import org.bukkit.event.inventory.FurnaceBurnEvent;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCreativeEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryPickupItemEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.inventory.PrepareItemCraftEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Keeps custom items out of vanilla processing while leaving storage to the owning module. */
public final class CustomItemInventoryGuard implements Listener {

  private static boolean processing(InventoryType type) {
    return switch (type) {
      case CHEST,
          BARREL,
          HOPPER,
          ENDER_CHEST,
          SHULKER_BOX,
          PLAYER,
          CREATIVE,
          SHELF,
          DECORATED_POT ->
          false;
      default -> true;
    };
  }

  private static boolean blocked(InventoryType type, @Nullable ItemStack item) {
    // A Storm upgrade leaves the underlying gear usable as gear.
    return switch (type) {
      case ANVIL, ENCHANTING, SMITHING, GRINDSTONE ->
          CustomItems.isRestricted(item) || CustomItems.containsPersonal(item);
      default -> CustomItems.containsCustom(item);
    };
  }

  private static final org.bukkit.NamespacedKey TIER =
      new org.bukkit.NamespacedKey("thestorm", "storm_tier");

  /** Only a primary piece of equipment can retain its tier through a native transformation. */
  static boolean losesIdentity(Inventory top, @Nullable ItemStack result) {
    int primary =
        switch (top.getType()) {
          case ANVIL, GRINDSTONE -> 0;
          case SMITHING -> 1;
          default -> -1;
        };
    if (primary < 0) return false;
    for (int i = 0; i < top.getSize() - 1; i++) {
      if (i != primary && CustomItems.containsCustom(top.getItem(i))) return true;
    }
    var base = top.getItem(primary);
    if (base == null || !CustomItems.containsCustom(base))
      return CustomItems.containsCustom(result);
    if (result == null || result.isEmpty() || result.getAmount() != 1) return true;
    var tier =
        base.getPersistentDataContainer()
            .get(TIER, org.bukkit.persistence.PersistentDataType.INTEGER);
    return tier == null
        || !tier.equals(
            result
                .getPersistentDataContainer()
                .get(TIER, org.bukkit.persistence.PersistentDataType.INTEGER));
  }

  private static boolean blockedInputs(Inventory inventory) {
    var type = inventory.getType();
    return Arrays.stream(inventory.getContents()).anyMatch(item -> blocked(type, item));
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void click(InventoryClickEvent event) {
    if (event instanceof InventoryCreativeEvent
        || event.getAction() == InventoryAction.CLONE_STACK) {
      if (CustomItems.containsCustom(event.getCursor())
          || CustomItems.containsCustom(event.getCurrentItem())) {
        event.setCancelled(true);
      }
      return;
    }
    if (intoBundle(event.getAction())
        && (CustomItems.containsPersonal(event.getCurrentItem())
            || CustomItems.containsPersonal(event.getCursor()))) {
      event.setCancelled(true);
      return;
    }
    if (blockedWorkstationClick(event)) event.setCancelled(true);
  }

  private static boolean blockedWorkstationClick(InventoryClickEvent event) {
    var top = event.getInventory();
    var type = top.getType();
    if (!processing(type) || event.getRawSlot() < 0) return false;
    if (event.getRawSlot() >= top.getSize()) {
      // Shift-click on the personal screen only rearranges player slots.
      return type != InventoryType.CRAFTING
          && event.getAction() == InventoryAction.MOVE_TO_OTHER_INVENTORY
          && blocked(type, event.getCurrentItem());
    }
    // Recipe-book and merchant auto-fill don't send a click for each ingredient. Recheck the
    // actual contents on every result take, including shift-click, hotbar swap and drop.
    if (event.getSlotType() == InventoryType.SlotType.RESULT
        || (type == InventoryType.MERCHANT && event.getRawSlot() == 2)) {
      return blockedInputs(top) || losesIdentity(top, event.getCurrentItem());
    }
    return blockedInsertion(event, type);
  }

  private static boolean blockedInsertion(InventoryClickEvent event, InventoryType type) {
    var incoming =
        switch (event.getClick()) {
          case NUMBER_KEY -> event.getWhoClicked().getInventory().getItem(event.getHotbarButton());
          case SWAP_OFFHAND -> event.getWhoClicked().getInventory().getItemInOffHand();
          default -> event.getCursor();
        };
    return blocked(type, incoming)
        || (event.getAction() == InventoryAction.PLACE_FROM_BUNDLE
            && CustomItems.containsCustom(incoming));
  }

  private static boolean intoBundle(InventoryAction action) {
    return switch (action) {
      case PLACE_ALL_INTO_BUNDLE,
          PLACE_SOME_INTO_BUNDLE,
          PICKUP_ALL_INTO_BUNDLE,
          PICKUP_SOME_INTO_BUNDLE ->
          true;
      default -> false;
    };
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void drag(InventoryDragEvent event) {
    var top = event.getInventory();
    if ((event.getWhoClicked().getGameMode() == GameMode.CREATIVE
            && CustomItems.containsCustom(event.getOldCursor()))
        || (processing(top.getType())
            && blocked(top.getType(), event.getOldCursor())
            && event.getRawSlots().stream().anyMatch(slot -> slot >= 0 && slot < top.getSize()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void prepare(PrepareItemCraftEvent event) {
    if (Arrays.stream(event.getInventory().getMatrix()).anyMatch(CustomItems::containsCustom)) {
      event.getInventory().setResult(null);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void result(PrepareResultEvent event) {
    if (processing(event.getInventory().getType())
        && (blockedInputs(event.getInventory())
            || losesIdentity(event.getInventory(), event.getResult()))) {
      event.setResult(null);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void enchant(EnchantItemEvent event) {
    if (blockedInputs(event.getInventory())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void move(InventoryMoveItemEvent event) {
    if (CustomItems.containsPersonal(event.getItem())
        || (processing(event.getDestination().getType())
            && CustomItems.containsCustom(event.getItem()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void pickup(InventoryPickupItemEvent event) {
    if (CustomItems.containsPersonal(event.getItem().getItemStack())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void craft(CrafterCraftEvent event) {
    if (event.getBlock().getState() instanceof Crafter crafter
        && blockedInputs(crafter.getInventory())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void dispense(BlockPreDispenseEvent event) {
    if (CustomItems.isCustom(event.getItemStack())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void cook(BlockCookEvent event) {
    if (CustomItems.isCustom(event.getSource())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void burn(FurnaceBurnEvent event) {
    if (CustomItems.isCustom(event.getFuel())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void brew(BrewEvent event) {
    if (blockedInputs(event.getContents())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void fuel(BrewingStandFuelEvent event) {
    if (CustomItems.isCustom(event.getFuel())) event.setCancelled(true);
  }
}
