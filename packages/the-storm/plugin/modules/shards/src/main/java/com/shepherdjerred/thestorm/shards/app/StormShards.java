package com.shepherdjerred.thestorm.shards.app;

import java.util.OptionalInt;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Storm Shards for other modules, for example to hand out shards as a quest or arena reward.
 * Published through {@code context.services()}; call on the main thread.
 */
public interface StormShards {

  /** A new stack of {@code amount} shards (1 up to the material's stack size). */
  ItemStack create(int amount);

  /** Whether {@code item} is a Storm Shard (by its {@code thestorm:shard} key only). */
  boolean isShard(ItemStack item);

  /** The Storm tier (1 to 5) of {@code item}, or empty when it has never been upgraded. */
  OptionalInt stormTier(ItemStack item);

  /**
   * The highest Storm tier (0 to 5) worn in armor slots or held in either hand; 0 when none of
   * those items carries a Storm tier.
   */
  default int highestEquippedTier(Player player) {
    var inventory = player.getInventory();
    var highest = tierOrZero(inventory.getHelmet());
    highest = Math.max(highest, tierOrZero(inventory.getChestplate()));
    highest = Math.max(highest, tierOrZero(inventory.getLeggings()));
    highest = Math.max(highest, tierOrZero(inventory.getBoots()));
    highest = Math.max(highest, tierOrZero(inventory.getItemInMainHand()));
    highest = Math.max(highest, tierOrZero(inventory.getItemInOffHand()));
    return highest;
  }

  private int tierOrZero(@Nullable ItemStack item) {
    return item == null ? 0 : stormTier(item).orElse(0);
  }
}
