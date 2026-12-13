package com.shepherdjerred.thestorm.core.item;

import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** Identifies personal copies issued by the documentation command. */
public final class FieldGuideItems {
  private static final NamespacedKey GUIDE = new NamespacedKey("thestorm", "field_guide");

  private FieldGuideItems() {}

  /** Applies the marker to a newly created written guidebook. */
  public static void mark(ItemStack item) {
    if (item.getType() != Material.WRITTEN_BOOK
        || !item.editPersistentDataContainer(
            data -> data.set(GUIDE, PersistentDataType.BOOLEAN, true))) {
      throw new IllegalArgumentException("a field guide must be a written book");
    }
  }

  /** Whether the item is one of the server's personal field guides. */
  public static boolean isGuide(@Nullable ItemStack item) {
    return item != null
        && item.getType() == Material.WRITTEN_BOOK
        && item.getPersistentDataContainer().has(GUIDE, PersistentDataType.BOOLEAN);
  }
}
