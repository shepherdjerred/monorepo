package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.GearConfig.Cost;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig.Trade;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Pays a trade out of a player's inventory and puts the goods in, in one step. It is worked out on
 * a copy first, so a trade that does not fit changes nothing.
 */
final class Barter {

  enum Outcome {
    DONE,
    MISSING,
    NO_ROOM
  }

  private final GearItems items;

  Barter(GearItems items) {
    this.items = items;
  }

  /**
   * How much of {@code cost} {@code inventory} holds. Only the exact thing counts: a prismarine
   * crystal is not Skyglass, and a renamed or enchanted vanilla item is not a plain one.
   */
  int held(Inventory inventory, Cost cost) {
    var total = 0;
    for (var item : storage(inventory)) {
      if (pays(item, cost)) {
        total += Objects.requireNonNull(item).getAmount();
      }
    }
    return total;
  }

  private boolean pays(@Nullable ItemStack item, Cost cost) {
    if (item == null || item.isEmpty()) {
      return false;
    }
    return cost.gear()
        .map(kind -> items.is(item, kind))
        .orElseGet(() -> item.isSimilar(ItemStack.of(material(cost))));
  }

  /** The vanilla item a price names. */
  static Material material(Cost cost) {
    return Objects.requireNonNull(
        Material.matchMaterial(cost.item()), "skygear.json: unknown item " + cost.item());
  }

  /** The main inventory and hotbar, without armour and the off hand. */
  private static List<@Nullable ItemStack> storage(Inventory inventory) {
    var copy = new ArrayList<@Nullable ItemStack>();
    for (var item : Objects.requireNonNull(inventory.getStorageContents())) {
      copy.add(item == null ? null : item.clone());
    }
    return copy;
  }

  Outcome trade(Player player, Trade trade) {
    var inventory = player.getInventory();
    var after = storage(inventory);
    for (var cost : trade.costs()) {
      if (!pay(after, cost)) {
        return Outcome.MISSING;
      }
    }
    if (!add(after, items.create(trade.gives(), trade.amount()))) {
      return Outcome.NO_ROOM;
    }
    inventory.setStorageContents(after.toArray(ItemStack[]::new));
    return Outcome.DONE;
  }

  private boolean pay(List<@Nullable ItemStack> slots, Cost cost) {
    var due = cost.count();
    for (var slot = 0; slot < slots.size() && due > 0; slot++) {
      var item = slots.get(slot);
      if (item == null || !pays(item, cost)) {
        continue;
      }
      var taken = Math.min(due, item.getAmount());
      due -= taken;
      slots.set(slot, item.getAmount() == taken ? null : item.asQuantity(item.getAmount() - taken));
    }
    return due == 0;
  }

  /** Tops up the stacks there are, then puts what is left into free slots. */
  private static boolean add(List<@Nullable ItemStack> slots, ItemStack goods) {
    var most = goods.getMaxStackSize();
    var left = goods.getAmount();
    for (var slot = 0; slot < slots.size() && left > 0; slot++) {
      var item = slots.get(slot);
      if (item != null && item.isSimilar(goods) && item.getAmount() < most) {
        var put = Math.min(left, most - item.getAmount());
        slots.set(slot, item.asQuantity(item.getAmount() + put));
        left -= put;
      }
    }
    for (var slot = 0; slot < slots.size() && left > 0; slot++) {
      var item = slots.get(slot);
      if (item == null || item.isEmpty()) {
        var put = Math.min(left, most);
        slots.set(slot, goods.asQuantity(put));
        left -= put;
      }
    }
    return left == 0;
  }
}
