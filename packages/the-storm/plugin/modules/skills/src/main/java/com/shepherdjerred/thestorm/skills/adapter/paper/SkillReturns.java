package com.shepherdjerred.thestorm.skills.adapter.paper;

import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** Plain perk returns travel with player data until there is room in survival. */
enum SkillReturns {
  LAPIS(Material.LAPIS_LAZULI, "skills_lapis_due"),
  ARROW(Material.ARROW, "skills_arrow_due"),
  EMERALD(Material.EMERALD, "skills_emerald_due");

  private final Material material;
  private final String keyName;

  SkillReturns(Material material, String name) {
    this.material = material;
    this.keyName = name;
  }

  private NamespacedKey key() {
    return new NamespacedKey("thestorm", keyName);
  }

  void give(Player player, int amount) {
    var key = key();
    var data = player.getPersistentDataContainer();
    int owed = Math.addExact(data.getOrDefault(key, PersistentDataType.INTEGER, 0), amount);
    var inventory = player.getInventory();
    var plain = ItemStack.of(material);
    int remaining = owed;
    for (int slot = 0; slot < 36 && remaining > 0; slot++) {
      var current = inventory.getItem(slot);
      if (current == null || !current.isSimilar(plain)) continue;
      int added = Math.min(remaining, Math.max(0, current.getMaxStackSize() - current.getAmount()));
      if (added > 0) inventory.setItem(slot, current.asQuantity(current.getAmount() + added));
      remaining -= added;
    }
    for (int slot = 0; slot < 36 && remaining > 0; slot++) {
      var current = inventory.getItem(slot);
      if (current != null && !current.isEmpty()) continue;
      int added = Math.min(remaining, plain.getMaxStackSize());
      inventory.setItem(slot, plain.asQuantity(added));
      remaining -= added;
    }
    if (remaining > 0) data.set(key, PersistentDataType.INTEGER, remaining);
    else data.remove(key);
  }

  static void retry(Player player) {
    for (var reward : values()) {
      if (player.getPersistentDataContainer().has(reward.key(), PersistentDataType.INTEGER)) {
        reward.give(player, 0);
      }
    }
  }
}
