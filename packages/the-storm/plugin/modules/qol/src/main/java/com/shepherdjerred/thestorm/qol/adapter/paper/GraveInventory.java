package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveItem;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

final class GraveInventory {
  private GraveInventory() {}

  /** Roll back all changes if the reservation no longer fits. */
  static boolean give(Player player, List<GraveItem> items, boolean all) {
    var inventory = player.getInventory();
    var before = copy(Blocks.contents(player));
    for (var item : items) {
      var stack = ItemCodec.decode(item.item());
      var slot = item.slot();
      if (all && slot.isPresent() && slot.getAsInt() < inventory.getSize()) {
        var current = inventory.getItem(slot.getAsInt());
        if (current == null || current.isEmpty()) {
          inventory.setItem(slot.getAsInt(), stack);
          continue;
        }
      }
      if (!inventory.addItem(stack).isEmpty()) {
        inventory.setContents(before);
        return false;
      }
    }
    return true;
  }

  /** The stacks, in order, that fit whole into what is free in {@code player}'s inventory. */
  static Set<Integer> fitting(Player player, GraveContents contents) {
    var storage = Blocks.storage(player.getInventory());
    var trial = player.getServer().createInventory(null, storage.length);
    trial.setStorageContents(copy(storage));
    var fits = new HashSet<Integer>();
    for (var item : contents.items()) {
      var before = copy(Blocks.storage(trial));
      if (trial.addItem(ItemCodec.decode(item.item())).isEmpty()) {
        fits.add(item.index());
      } else {
        trial.setStorageContents(before);
      }
    }
    return fits;
  }

  private static @Nullable ItemStack[] copy(@Nullable ItemStack[] stacks) {
    @Nullable ItemStack[] copy = new ItemStack[stacks.length];
    for (var i = 0; i < stacks.length; i++) {
      var stack = stacks[i];
      copy[i] = stack == null ? null : stack.clone();
    }
    return copy;
  }
}
