package com.shepherdjerred.mcbridge.adapter.paper;

import java.util.Map;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/**
 * The vanilla result of using a minecart item on a rail: the cart is put on the rail and an {@link
 * EntityPlaceEvent} names the player, so plugins that record or refuse placed carts see it. A
 * cancelled event removes the cart again; outside creative mode the item is used up.
 */
public final class VanillaMinecart {
  private VanillaMinecart() {}

  private static final Map<Material, EntityType> CARTS =
      Map.of(
          Material.MINECART, EntityType.MINECART,
          Material.CHEST_MINECART, EntityType.CHEST_MINECART,
          Material.HOPPER_MINECART, EntityType.HOPPER_MINECART,
          Material.FURNACE_MINECART, EntityType.FURNACE_MINECART,
          Material.TNT_MINECART, EntityType.TNT_MINECART);

  /**
   * Puts the minecart {@code player} holds on the rail at {@code block}, or returns null when the
   * hand holds no minecart or the block is no rail.
   *
   * @return a short description of what happened
   */
  public static @Nullable String place(Plugin plugin, Player player, Block block) {
    ItemStack hand = player.getInventory().getItemInMainHand();
    EntityType type = CARTS.get(hand.getType());
    if (type == null || !Tag.RAILS.isTagged(block.getType())) {
      return null;
    }
    Location at = block.getLocation().add(0.5, 0.0625, 0.5);
    Entity cart = block.getWorld().spawnEntity(at, type);
    EntityPlaceEvent event =
        new EntityPlaceEvent(cart, player, block, BlockFace.UP, EquipmentSlot.HAND);
    plugin.getServer().getPluginManager().callEvent(event);
    if (event.isCancelled()) {
      cart.remove();
      return "an EntityPlaceEvent listener cancelled placing " + type.getKey().asString();
    }
    if (player.getGameMode() != GameMode.CREATIVE) {
      hand.setAmount(hand.getAmount() - 1);
      player.getInventory().setItemInMainHand(hand);
    }
    return "placed " + type.getKey().asString() + " " + cart.getUniqueId();
  }
}
