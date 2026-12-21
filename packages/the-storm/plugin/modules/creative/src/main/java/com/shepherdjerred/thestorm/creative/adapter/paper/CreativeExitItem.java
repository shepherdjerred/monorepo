package com.shepherdjerred.thestorm.creative.adapter.paper;

import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import java.util.List;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * The "Leave Creative" door in a visitor's hotbar. Right-clicking it leaves creative; dropping it
 * deletes it until the next visit; it never places as a block. A creative player may copy it with
 * middle-click, and every copy works the same way. The creative body is discarded on leave, so the
 * item never reaches survival.
 */
public final class CreativeExitItem implements Listener {

  static final NamespacedKey KEY = new NamespacedKey("thestorm", "creative_exit");
  static final int PREFERRED_SLOT = 8;
  private static final int HOTBAR = 9;

  private final Consumer<Player> leave;

  /**
   * @param leave leaves creative for the player who used the item
   */
  public CreativeExitItem(Consumer<Player> leave) {
    this.leave = leave;
  }

  /** A fresh exit item. */
  static ItemStack create() {
    var stack = new ItemStack(Material.OAK_DOOR);
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(CreativeCopy.exitItemName(), NamedTextColor.GOLD)
              .decoration(TextDecoration.ITALIC, false));
      meta.lore(
          List.of(lore(CreativeCopy.exitItemLoreReturn()), lore(CreativeCopy.exitItemLoreDrop())));
      meta.getPersistentDataContainer().set(KEY, PersistentDataType.BOOLEAN, true);
    });
    return stack;
  }

  /** Whether {@code item} is an exit item. */
  static boolean marked(@Nullable ItemStack item) {
    return item != null
        && item.hasItemMeta()
        && item.getItemMeta().getPersistentDataContainer().has(KEY, PersistentDataType.BOOLEAN);
  }

  /**
   * Puts an exit item in {@code player}'s hotbar unless they already carry one: the last hotbar
   * slot when it is empty, else the first empty hotbar slot, else nowhere.
   */
  static void give(Player player) {
    var inventory = player.getInventory();
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (marked(inventory.getItem(slot))) {
        return;
      }
    }
    var free = emptyHotbarSlot(inventory);
    if (free >= 0) {
      inventory.setItem(free, create());
    }
  }

  private static int emptyHotbarSlot(PlayerInventory inventory) {
    if (empty(inventory.getItem(PREFERRED_SLOT))) {
      return PREFERRED_SLOT;
    }
    for (var slot = 0; slot < HOTBAR; slot++) {
      if (empty(inventory.getItem(slot))) {
        return slot;
      }
    }
    return -1;
  }

  private static boolean empty(@Nullable ItemStack item) {
    return item == null || item.isEmpty();
  }

  private static Component lore(String text) {
    return Component.text(text, NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false);
  }

  @EventHandler
  void use(PlayerInteractEvent event) {
    var action = event.getAction();
    if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) {
      return;
    }
    if (!marked(event.getItem())) {
      return;
    }
    event.setUseItemInHand(Event.Result.DENY);
    event.setUseInteractedBlock(Event.Result.DENY);
    var player = event.getPlayer();
    if (event.getHand() == EquipmentSlot.OFF_HAND
        && marked(player.getInventory().getItemInMainHand())) {
      return;
    }
    leave.accept(player);
  }

  @EventHandler
  void place(BlockPlaceEvent event) {
    if (marked(event.getItemInHand())) {
      event.setCancelled(true);
    }
  }

  @EventHandler
  void dropped(ItemSpawnEvent event) {
    if (marked(event.getEntity().getItemStack())) {
      event.setCancelled(true);
    }
  }
}
