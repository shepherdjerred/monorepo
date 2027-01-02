package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.DuelItem;
import com.shepherdjerred.thestorm.arena.domain.duel.FairKit;
import io.papermc.paper.registry.RegistryAccess;
import io.papermc.paper.registry.RegistryKey;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.key.Key;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.PotionType;

/** A custom kit is reconstructed entirely from allowed vanilla attributes at preview and equip. */
final class DuelCatalog {
  static final List<Material> WEAPONS =
      List.of(
          Material.WOODEN_SWORD,
          Material.STONE_SWORD,
          Material.COPPER_SWORD,
          Material.IRON_SWORD,
          Material.GOLDEN_SWORD,
          Material.DIAMOND_SWORD,
          Material.NETHERITE_SWORD,
          Material.WOODEN_AXE,
          Material.STONE_AXE,
          Material.COPPER_AXE,
          Material.IRON_AXE,
          Material.GOLDEN_AXE,
          Material.DIAMOND_AXE,
          Material.NETHERITE_AXE,
          Material.WOODEN_SPEAR,
          Material.STONE_SPEAR,
          Material.COPPER_SPEAR,
          Material.IRON_SPEAR,
          Material.GOLDEN_SPEAR,
          Material.DIAMOND_SPEAR,
          Material.NETHERITE_SPEAR,
          Material.BOW,
          Material.CROSSBOW,
          Material.MACE,
          Material.SHIELD);
  static final List<Material> SUPPLIES =
      List.of(
          Material.ARROW,
          Material.SPECTRAL_ARROW,
          Material.WIND_CHARGE,
          Material.ENDER_PEARL,
          Material.EXPERIENCE_BOTTLE,
          Material.MILK_BUCKET,
          Material.HONEY_BOTTLE,
          Material.APPLE,
          Material.GOLDEN_APPLE,
          Material.ENCHANTED_GOLDEN_APPLE,
          Material.GOLDEN_CARROT,
          Material.COOKED_BEEF,
          Material.COOKED_PORKCHOP,
          Material.COOKED_CHICKEN,
          Material.BREAD,
          Material.BAKED_POTATO);
  static final List<Material> BOTTLES =
      List.of(
          Material.POTION,
          Material.SPLASH_POTION,
          Material.LINGERING_POTION,
          Material.TIPPED_ARROW);
  static final List<PotionType> EFFECTS =
      List.of(
          PotionType.HEALING,
          PotionType.STRONG_HEALING,
          PotionType.HARMING,
          PotionType.STRONG_HARMING,
          PotionType.SWIFTNESS,
          PotionType.STRONG_SWIFTNESS,
          PotionType.LONG_SWIFTNESS,
          PotionType.REGENERATION,
          PotionType.LONG_REGENERATION,
          PotionType.STRONG_REGENERATION,
          PotionType.STRENGTH,
          PotionType.LONG_STRENGTH,
          PotionType.STRONG_STRENGTH,
          PotionType.POISON,
          PotionType.LONG_POISON,
          PotionType.STRONG_POISON,
          PotionType.WEAKNESS,
          PotionType.LONG_WEAKNESS,
          PotionType.SLOWNESS,
          PotionType.STRONG_SLOWNESS,
          PotionType.LONG_SLOWNESS,
          PotionType.LEAPING,
          PotionType.LONG_LEAPING,
          PotionType.STRONG_LEAPING,
          PotionType.SLOW_FALLING,
          PotionType.LONG_SLOW_FALLING,
          PotionType.FIRE_RESISTANCE,
          PotionType.LONG_FIRE_RESISTANCE,
          PotionType.TURTLE_MASTER,
          PotionType.LONG_TURTLE_MASTER,
          PotionType.STRONG_TURTLE_MASTER,
          PotionType.INVISIBILITY,
          PotionType.LONG_INVISIBILITY);
  private static final List<String> PARTS = List.of("BOOTS", "LEGGINGS", "CHESTPLATE", "HELMET");
  static final List<Material> ARMOR = armor();

  private DuelCatalog() {}

  private static List<Material> armor() {
    var result = new ArrayList<Material>();
    for (var tier :
        List.of("LEATHER", "CHAINMAIL", "COPPER", "IRON", "GOLDEN", "DIAMOND", "NETHERITE")) {
      for (var part : PARTS) result.add(Material.valueOf(tier + "_" + part));
    }
    return List.copyOf(result);
  }

  static boolean fits(int slot, Material type) {
    if (slot < 0 || slot > 40) return false;
    if (slot >= 36 && slot < 40)
      return ARMOR.contains(type) && type.name().endsWith("_" + PARTS.get(slot - 36));
    return WEAPONS.contains(type)
        || ARMOR.contains(type)
        || SUPPLIES.contains(type)
        || BOTTLES.contains(type);
  }

  static boolean allowed(ItemStack stack, Enchantment enchantment) {
    return enchantment.key().namespace().equals("minecraft")
        && enchantment.canEnchantItem(stack)
        && (stack.containsEnchantment(enchantment)
            || !stack.getItemMeta().hasConflictingEnchant(enchantment));
  }

  static List<Enchantment> options(ItemStack stack) {
    return RegistryAccess.registryAccess().getRegistry(RegistryKey.ENCHANTMENT).stream()
        .filter(enchant -> allowed(stack, enchant))
        .toList();
  }

  static ItemStack build(int slot, DuelItem recipe) {
    var type = Material.valueOf(recipe.material());
    if (!fits(slot, type)
        || recipe.amount() > type.getMaxStackSize()
        || BOTTLES.contains(type) == recipe.potion().isEmpty())
      throw new IllegalArgumentException("Invalid duel slot " + slot);
    var stack = ItemStack.of(type, recipe.amount());
    if (BOTTLES.contains(type)) {
      var potion = PotionType.valueOf(recipe.potion());
      if (!EFFECTS.contains(potion)
          || !stack.editMeta(PotionMeta.class, meta -> meta.setBasePotionType(potion)))
        throw new IllegalArgumentException("Invalid duel potion");
    }
    recipe
        .enchantments()
        .forEach((name, level) -> {
          var enchant =
              RegistryAccess.registryAccess()
                  .getRegistry(RegistryKey.ENCHANTMENT)
                  .get(Key.key(name));
          if (enchant == null || level > enchant.getMaxLevel() || !allowed(stack, enchant))
            throw new IllegalArgumentException("Invalid duel enchantment " + name);
          stack.addEnchantment(enchant, level);
        });
    return stack;
  }

  static Optional<DuelItem> read(int slot, ItemStack stack) {
    var type = stack.getType();
    if (!fits(slot, type) || stack.getAmount() > type.getMaxStackSize()) return Optional.empty();
    var potion = "";
    if (stack.getItemMeta() instanceof PotionMeta meta) {
      var effect = meta.getBasePotionType();
      if (effect == null || !EFFECTS.contains(effect) || meta.hasCustomEffects())
        return Optional.empty();
      potion = effect.name();
    }
    var enchants = new HashMap<String, Integer>();
    stack.getEnchantments().forEach((e, n) -> enchants.put(e.key().asString(), n));
    try {
      var recipe = new DuelItem(type.name(), stack.getAmount(), potion, enchants);
      build(slot, recipe);
      return Optional.of(recipe);
    } catch (IllegalArgumentException invalid) {
      return Optional.empty();
    }
  }

  static Map<Integer, DuelItem> copy(FairKit kit) {
    var gear = FairEquipment.of(kit);
    var result = new HashMap<Integer, DuelItem>();
    for (var i = 0; i < gear.armor().size(); i++) {
      var slot = 39 - i;
      result.put(slot, read(slot, gear.armor().get(i)).orElseThrow());
    }
    if (gear.shield()) result.put(40, read(40, ItemStack.of(Material.SHIELD)).orElseThrow());
    var slot = kit == FairKit.BOXER ? 1 : 0;
    for (var stack : gear.inventory()) {
      result.put(slot, read(slot, stack).orElseThrow());
      slot++;
    }
    return Map.copyOf(result);
  }
}
