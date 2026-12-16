package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.survival.GearRarity;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;

/** Applies rarity enchantments when survival gear is upgraded. */
final class SurvivalRarityEnchantments {
  private SurvivalRarityEnchantments() {}

  static void apply(ItemStack item, GearRarity rarity) {
    var primary =
        SurvivalItems.armorSlot(item.getType()).isPresent()
            ? Enchantment.PROTECTION
            : SurvivalEquipment.primary(item);
    if (primary.canEnchantItem(item) && !item.getItemMeta().hasConflictingEnchant(primary))
      item.addEnchantment(
          primary,
          Math.max(
              item.getEnchantmentLevel(primary),
              Math.min(primary.getMaxLevel(), rarity.primaryLevel())));
    if (Enchantment.UNBREAKING.canEnchantItem(item))
      item.addEnchantment(
          Enchantment.UNBREAKING,
          Math.max(
              item.getEnchantmentLevel(Enchantment.UNBREAKING),
              rarity == GearRarity.UNCOMMON ? 1 : 3));
    if (item.getType() == Material.TRIDENT)
      item.addEnchantment(
          Enchantment.LOYALTY,
          Math.max(
              item.getEnchantmentLevel(Enchantment.LOYALTY),
              rarity == GearRarity.UNCOMMON ? 1 : 3));
    if (item.getType() == Material.CROSSBOW)
      item.addEnchantment(
          Enchantment.PIERCING,
          Math.max(
              item.getEnchantmentLevel(Enchantment.PIERCING),
              rarity == GearRarity.UNCOMMON ? 1 : 4));
  }
}
