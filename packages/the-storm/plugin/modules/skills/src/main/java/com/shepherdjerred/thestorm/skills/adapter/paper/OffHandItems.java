package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.OffHandUse.OffHandItem;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Classifies off-hand items for right-clicks and consumes off-hand supplies for repairs. */
final class OffHandItems {

  private static final int FULL_FOOD_LEVEL = 20;

  /** Main-hand items that consume a right-click themselves, so the off-hand never sees it. */
  private static final Set<Material> MAIN_HAND_USES =
      Set.of(Material.BOW, Material.CROSSBOW, Material.TRIDENT, Material.FISHING_ROD);

  /** Items used from the hand on any right-click. */
  private static final Set<Material> USABLE =
      Set.of(
          Material.BOW,
          Material.CROSSBOW,
          Material.TRIDENT,
          Material.FISHING_ROD,
          Material.POTION,
          Material.SPLASH_POTION,
          Material.LINGERING_POTION,
          Material.HONEY_BOTTLE,
          Material.BUCKET,
          Material.ENDER_PEARL,
          Material.ENDER_EYE,
          Material.FIREWORK_ROCKET,
          Material.SNOWBALL,
          Material.EGG,
          Material.EXPERIENCE_BOTTLE,
          Material.WIND_CHARGE,
          Material.FIRE_CHARGE,
          Material.FLINT_AND_STEEL,
          Material.BONE_MEAL,
          Material.SPYGLASS,
          Material.GOAT_HORN,
          Material.BRUSH);

  /** Foods eaten even on a full hunger bar. */
  private static final Set<Material> ALWAYS_EDIBLE =
      Set.of(Material.GOLDEN_APPLE, Material.ENCHANTED_GOLDEN_APPLE, Material.CHORUS_FRUIT);

  /** Items that place a block although their material is not itself a block. */
  private static final Set<Material> BLOCK_PLACERS =
      Set.of(
          Material.WHEAT_SEEDS,
          Material.BEETROOT_SEEDS,
          Material.MELON_SEEDS,
          Material.PUMPKIN_SEEDS,
          Material.TORCHFLOWER_SEEDS,
          Material.PITCHER_POD,
          Material.REDSTONE,
          Material.STRING,
          Material.ARMOR_STAND,
          Material.ITEM_FRAME,
          Material.GLOW_ITEM_FRAME,
          Material.PAINTING);

  private OffHandItems() {}

  static void consumeOne(Player player, ItemStack supplies) {
    if (supplies.getAmount() <= 1) {
      player.getInventory().setItemInOffHand(null);
    } else {
      supplies.setAmount(supplies.getAmount() - 1);
      player.getInventory().setItemInOffHand(supplies);
    }
  }

  static boolean mainHandHasUse(Material material) {
    return MAIN_HAND_USES.contains(material);
  }

  static OffHandItem classify(Player player, Material material) {
    if (material.isAir()) {
      return OffHandItem.INERT;
    }
    if (material == Material.SHIELD) {
      return OffHandItem.SHIELD;
    }
    if (isUsable(material)) {
      return OffHandItem.USABLE;
    }
    if (material.isEdible()) {
      return canEat(player, material) ? OffHandItem.USABLE : OffHandItem.INERT;
    }
    if (material.isBlock() || BLOCK_PLACERS.contains(material) || isPlacedEntity(material)) {
      return OffHandItem.PLACEABLE_BLOCK;
    }
    return OffHandItem.INERT;
  }

  private static boolean isUsable(Material material) {
    var name = material.name();
    return USABLE.contains(material) || name.endsWith("_BUCKET") || name.endsWith("_SPAWN_EGG");
  }

  private static boolean isPlacedEntity(Material material) {
    var name = material.name();
    return name.endsWith("_BOAT") || name.endsWith("_RAFT") || name.endsWith("MINECART");
  }

  private static boolean canEat(Player player, Material material) {
    return ALWAYS_EDIBLE.contains(material) || player.getFoodLevel() < FULL_FOOD_LEVEL;
  }
}
