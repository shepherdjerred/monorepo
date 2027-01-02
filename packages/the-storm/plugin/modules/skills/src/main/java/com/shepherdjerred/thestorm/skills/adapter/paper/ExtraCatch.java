package com.shepherdjerred.thestorm.skills.adapter.paper;

import org.bukkit.Tag;
import org.bukkit.inventory.ItemStack;

/** Decides which catches the Fishing skill may give twice. */
final class ExtraCatch {
  private ExtraCatch() {}

  /**
   * Whether a second one of {@code caught} may drop. Items the plugin makes carry its data and are
   * never copied, except its fish, which are still ordinary fish.
   */
  static boolean allowed(ItemStack caught) {
    return Tag.ITEMS_FISHES.isTagged(caught.getType())
        || caught.getPersistentDataContainer().isEmpty();
  }
}
