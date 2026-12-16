package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.app.ReturnItems;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * The Return to Death Point recovery compass. It takes a free hotbar slot, or a free inventory
 * slot, and never moves an item the player put somewhere.
 */
final class ReturnToken {
  static final String NAME = EssentialsCopy.returnTokenName();
  static final int FIRST_DEATHS = 5;

  /** The hotbar slot Return has always started in. */
  static final int PREFERRED_SLOT = 7;

  private static final int HOTBAR = 9;
  private static final int STORAGE = 36;
  private static final NamespacedKey OWNER = ReturnItems.OWNER;
  private static final NamespacedKey WORLD = new NamespacedKey("thestorm", "return_world");
  private static final NamespacedKey X = new NamespacedKey("thestorm", "return_x");
  private static final NamespacedKey Y = new NamespacedKey("thestorm", "return_y");
  private static final NamespacedKey Z = new NamespacedKey("thestorm", "return_z");
  private static final NamespacedKey YAW = new NamespacedKey("thestorm", "return_yaw");
  private static final NamespacedKey PITCH = new NamespacedKey("thestorm", "return_pitch");

  private ReturnToken() {}

  static boolean marked(@Nullable ItemStack item) {
    return ReturnItems.isReturn(item);
  }

  /** Whether {@code item} is a Return item made for the player {@code owner}. */
  static boolean ownedBy(@Nullable ItemStack item, UUID owner) {
    if (item == null || !marked(item)) return false;
    var stored =
        item.getItemMeta().getPersistentDataContainer().get(OWNER, PersistentDataType.STRING);
    return owner.toString().equals(stored);
  }

  /**
   * A Return item that teleports {@code player} back to {@code death}.
   *
   * @param later how many more Return items future deaths will bring after this one
   */
  static ItemStack item(Player player, Location death, int later) {
    var stack = new ItemStack(Material.RECOVERY_COMPASS);
    stack.editMeta(meta -> {
      meta.displayName(Component.text(NAME));
      meta.lore(
          List.of(
              Component.text(EssentialsCopy.returnTokenLoreUse()),
              Component.text(
                  later > 0
                      ? EssentialsCopy.returnTokenLoreMore(later)
                      : EssentialsCopy.returnTokenLoreLast()),
              Component.text(EssentialsCopy.returnTokenLoreDrop())));
      var data = meta.getPersistentDataContainer();
      data.set(OWNER, PersistentDataType.STRING, player.getUniqueId().toString());
      data.set(WORLD, PersistentDataType.STRING, death.getWorld().getName());
      data.set(X, PersistentDataType.DOUBLE, death.getX());
      data.set(Y, PersistentDataType.DOUBLE, death.getY());
      data.set(Z, PersistentDataType.DOUBLE, death.getZ());
      data.set(YAW, PersistentDataType.FLOAT, death.getYaw());
      data.set(PITCH, PersistentDataType.FLOAT, death.getPitch());
    });
    return stack;
  }

  static Optional<Location> destination(org.bukkit.Server server, ItemStack item) {
    if (!marked(item)) return Optional.empty();
    var data = item.getItemMeta().getPersistentDataContainer();
    var worldName = data.get(WORLD, PersistentDataType.STRING);
    var x = data.get(X, PersistentDataType.DOUBLE);
    var y = data.get(Y, PersistentDataType.DOUBLE);
    var z = data.get(Z, PersistentDataType.DOUBLE);
    var yaw = data.get(YAW, PersistentDataType.FLOAT);
    var pitch = data.get(PITCH, PersistentDataType.FLOAT);
    if (worldName == null || x == null || y == null || z == null || yaw == null || pitch == null) {
      return Optional.empty();
    }
    World world = server.getWorld(worldName);
    if (world == null) return Optional.empty();
    return Optional.of(new Location(world, x, y, z, yaw, pitch));
  }

  /** Places the item, returning false when it had to be dropped. */
  static boolean place(Player player, ItemStack item) {
    var inventory = player.getInventory();
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (marked(inventory.getItem(slot))) inventory.setItem(slot, null);
    }
    var empty = emptySlot(inventory);
    if (empty == -1) {
      player.getWorld().dropItem(Positions.current(player), item);
      return false;
    }
    inventory.setItem(empty, item);
    return true;
  }

  static void remove(Player player) {
    var inventory = player.getInventory();
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (marked(inventory.getItem(slot))) inventory.setItem(slot, null);
    }
  }

  /**
   * {@link #PREFERRED_SLOT} when free, then the right-most other empty hotbar slot, else the first
   * empty inventory slot, else -1. Holding it turns clicks into a teleport, so it stays out of the
   * first hotbar slot whenever there is room elsewhere.
   */
  private static int emptySlot(PlayerInventory inventory) {
    if (empty(inventory, PREFERRED_SLOT)) return PREFERRED_SLOT;
    for (var slot = HOTBAR - 1; slot >= 0; slot--) {
      if (empty(inventory, slot)) return slot;
    }
    for (var slot = HOTBAR; slot < STORAGE; slot++) {
      if (empty(inventory, slot)) return slot;
    }
    return -1;
  }

  private static boolean empty(PlayerInventory inventory, int slot) {
    var existing = inventory.getItem(slot);
    return existing == null || existing.isEmpty();
  }
}
