package com.shepherdjerred.thestorm.essentials.app;

import org.bukkit.NamespacedKey;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Recognises the Return to Death Point item a death leaves, so other modules (inventory sorting)
 * can leave it where the player put it.
 */
public final class ReturnItems {
  /** Marks a Return item with the UUID of the player it belongs to. */
  public static final NamespacedKey OWNER = new NamespacedKey("thestorm", "return_owner");

  private ReturnItems() {}

  /** Whether {@code item} is a Return to Death Point item. */
  public static boolean isReturn(@Nullable ItemStack item) {
    return item != null
        && item.hasItemMeta()
        && item.getItemMeta().getPersistentDataContainer().has(OWNER, PersistentDataType.STRING);
  }
}
