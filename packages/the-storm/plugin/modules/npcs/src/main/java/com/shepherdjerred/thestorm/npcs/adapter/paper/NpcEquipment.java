package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Item;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Slot;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import io.papermc.paper.datacomponent.DataComponentTypes;
import java.util.Map;
import org.bukkit.Material;
import org.bukkit.inventory.EntityEquipment;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;

/** Dresses the body without changing its combat attributes. */
final class NpcEquipment {

  private NpcEquipment() {}

  static void apply(EntityEquipment equipment, NpcDefinition npc) {
    var outfit = npc.appearance().equipment();
    if (outfit.isEmpty() && npc.roles().contains("guard")) {
      outfit = Map.of(Slot.HAND, Item.IRON_SWORD);
    }
    for (var slot : Slot.values()) {
      var item = outfit.get(slot);
      equipment.setItem(
          EquipmentSlot.valueOf(slot.name()), item == null ? null : cosmetic(item), true);
    }
  }

  private static ItemStack cosmetic(Item item) {
    var stack = new ItemStack(Material.valueOf(item.name()));
    stack.unsetData(DataComponentTypes.ATTRIBUTE_MODIFIERS);
    stack.setData(DataComponentTypes.UNBREAKABLE);
    return stack;
  }
}
