package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import io.papermc.paper.datacomponent.DataComponentTypes;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;

/** Temporary items are always distinct from the saved originals, including armor and off-hand. */
final class DuelGear {
  private final Keys keys;

  DuelGear(Keys keys) {
    this.keys = keys;
  }

  void equip(Player player, Duel.Gear gear, ItemData saved) {
    PlayerStates.wipe(player, GameMode.ADVENTURE);
    player.setExhaustion(0);
    player.setNoDamageTicks(0);
    player.setFallDistance(0);
    var inventory = player.getInventory();
    if (gear == Duel.Gear.BYO) {
      var copies = ItemStack.deserializeItemsFromBytes(saved.bytes());
      for (var copy : copies) {
        if (copy.isEmpty()) continue;
        keys.tag(copy);
        // Spell cooldowns are checked server-side for this life, independently of survival.
        if (copy.getType() == Material.PAPER) copy.unsetData(DataComponentTypes.USE_COOLDOWN);
      }
      inventory.setContents(copies);
    } else {
      fair(inventory);
    }
  }

  private void fair(PlayerInventory inventory) {
    inventory.setHelmet(item(Material.IRON_HELMET, 1));
    inventory.setChestplate(item(Material.IRON_CHESTPLATE, 1));
    inventory.setLeggings(item(Material.IRON_LEGGINGS, 1));
    inventory.setBoots(item(Material.IRON_BOOTS, 1));
    inventory.setItemInOffHand(item(Material.SHIELD, 1));
    inventory.setItem(0, item(Material.IRON_SWORD, 1));
    inventory.setItem(1, item(Material.BOW, 1));
    inventory.setItem(2, item(Material.COOKED_BEEF, 8));
    inventory.setItem(8, item(Material.ARROW, 24));
    inventory.setHeldItemSlot(0);
  }

  private ItemStack item(Material type, int amount) {
    var result = ItemStack.of(type, amount);
    keys.tag(result);
    return result;
  }
}
