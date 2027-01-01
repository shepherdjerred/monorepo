package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.cast.ReagentCost;
import com.shepherdjerred.thestorm.spells.domain.cast.ReagentPlan;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;

/**
 * Reagents in a player's inventory (hotbar and backpack). Only plain stacks count: a renamed,
 * enchanted or plugin item (a spell scroll, a Storm Shard) is never spent as a reagent.
 */
final class Reagents {

  /** Slots 0-35: the hotbar and backpack. */
  private static final int STORAGE_SLOTS = 36;

  private Reagents() {}

  /** The plain stacks of the materials {@code cost} names. */
  static List<ReagentPlan.Stack> stacks(PlayerInventory inventory, ReagentCost cost) {
    return stacks(inventory, cost, false);
  }

  static List<ReagentPlan.Stack> stacks(
      PlayerInventory inventory, ReagentCost cost, boolean copied) {
    var stacks = new ArrayList<ReagentPlan.Stack>();
    for (var slot = 0; slot < STORAGE_SLOTS; slot++) {
      var item = inventory.getItem(slot);
      if (item == null || item.isEmpty()) {
        continue;
      }
      var material = item.getType().name();
      if (cost.amounts().containsKey(material) && isPlain(item, copied)) {
        stacks.add(new ReagentPlan.Stack(slot, material, item.getAmount()));
      }
    }
    return stacks;
  }

  private static boolean isPlain(ItemStack item, boolean copied) {
    var plain = ItemStack.of(item.getType());
    if (copied) {
      // Match only the arena's copy of a vanilla stack. Never strip its tag or spend a real stack.
      plain.editPersistentDataContainer(
          pdc -> pdc.set(DuelMagic.ARENA_ITEM, PersistentDataType.BOOLEAN, true));
    }
    return item.isSimilar(plain);
  }

  /** Removes {@code cost} from {@code inventory}; the caller has checked it can pay. */
  static void take(PlayerInventory inventory, ReagentCost cost) {
    reserve(inventory, cost, false);
  }

  /** Reserves a focus's payment before an asynchronous effect can change the inventory. */
  static List<ItemStack> reserve(PlayerInventory inventory, ReagentCost cost, boolean copied) {
    var reserved = new ArrayList<ItemStack>();
    for (var take : ReagentPlan.takes(cost, stacks(inventory, cost, copied))) {
      var item = inventory.getItem(take.slot());
      if (item == null || !isPlain(item, copied) || item.getAmount() < take.amount()) {
        throw new IllegalStateException("reagent slot " + take.slot() + " changed mid-cast");
      }
      reserved.add(item.asQuantity(take.amount()));
      var left = item.getAmount() - take.amount();
      inventory.setItem(take.slot(), left == 0 ? null : item.asQuantity(left));
    }
    return reserved;
  }

  /** Returns a failed cast's reservation; the caller handles any full-inventory leftovers. */
  static Map<Integer, ItemStack> refund(PlayerInventory inventory, List<ItemStack> reserved) {
    return reserved.isEmpty() ? Map.of() : inventory.addItem(reserved.toArray(ItemStack[]::new));
  }
}
