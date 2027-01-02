package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.arena.domain.duel.FairKit;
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

  void equip(Player player, DuelRules rules, ItemData saved) {
    PlayerStates.wipe(player, GameMode.ADVENTURE);
    player.setExhaustion(0);
    player.setNoDamageTicks(0);
    player.setFallDistance(0);
    var inventory = player.getInventory();
    if (rules.gear() == Duel.Gear.BYO) {
      var copies = ItemStack.deserializeItemsFromBytes(saved.bytes());
      for (var copy : copies) {
        if (copy.isEmpty()) continue;
        keys.tag(copy);
        // Spell cooldowns are checked server-side for this life, independently of survival.
        if (copy.getType() == Material.PAPER) copy.unsetData(DataComponentTypes.USE_COOLDOWN);
      }
      inventory.setContents(copies);
    } else if (rules.gear() == Duel.Gear.CUSTOM) {
      inventory.setHeldItemSlot(0);
      rules
          .lobby()
          .custom()
          .forEach((slot, recipe) -> {
            var stack = DuelCatalog.build(slot, recipe);
            keys.tag(stack);
            inventory.setItem(slot, stack);
          });
    } else {
      fair(inventory, rules.kit());
    }
  }

  private void fair(PlayerInventory inventory, FairKit kit) {
    var loadout = FairEquipment.of(kit);
    var armor = loadout.armor();
    armor.forEach(keys::tag);
    inventory.setHelmet(armor.get(0));
    inventory.setChestplate(armor.get(1));
    inventory.setLeggings(armor.get(2));
    inventory.setBoots(armor.get(3));
    if (loadout.shield()) {
      var shield = ItemStack.of(Material.SHIELD);
      keys.tag(shield);
      inventory.setItemInOffHand(shield);
    }
    var supplies = loadout.inventory();
    for (var slot = 0; slot < supplies.size(); slot++) {
      var item = supplies.get(slot);
      keys.tag(item);
      inventory.setItem(slot, item);
    }
    // Boxer retains an empty selected slot even though the kit includes food.
    inventory.setHeldItemSlot(kit == FairKit.BOXER ? 1 : 0);
  }
}
