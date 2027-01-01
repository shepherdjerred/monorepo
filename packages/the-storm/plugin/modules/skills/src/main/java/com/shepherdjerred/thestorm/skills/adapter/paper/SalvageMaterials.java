package com.shepherdjerred.thestorm.skills.adapter.paper;

import java.util.Optional;
import org.bukkit.Material;

/** Maps salvageable tools, weapons, and armor to their base crafting material and count. */
final class SalvageMaterials {

  record Spec(Material ingredient, int baseCount) {}

  private SalvageMaterials() {}

  static Optional<Spec> spec(Material item) {
    String name = item.name();
    int count = baseCount(name);
    if (count <= 0) {
      return Optional.empty();
    }
    return ingredient(name).map(mat -> new Spec(mat, mat == Material.NETHERITE_INGOT ? 1 : count));
  }

  private static int baseCount(String name) {
    if (name.endsWith("_PICKAXE") || name.endsWith("_AXE")) {
      return 3;
    }
    if (name.endsWith("_SWORD") || name.endsWith("_HOE")) {
      return 2;
    }
    if (name.endsWith("_SHOVEL")) {
      return 1;
    }
    if (name.endsWith("_HELMET")) {
      return 5;
    }
    if (name.endsWith("_CHESTPLATE")) {
      return 8;
    }
    if (name.endsWith("_LEGGINGS")) {
      return 7;
    }
    if (name.endsWith("_BOOTS")) {
      return 4;
    }
    return 0;
  }

  private static Optional<Material> ingredient(String name) {
    if (name.startsWith("IRON_")) {
      return Optional.of(Material.IRON_INGOT);
    }
    if (name.startsWith("DIAMOND_")) {
      return Optional.of(Material.DIAMOND);
    }
    if (name.startsWith("NETHERITE_")) {
      return Optional.of(Material.NETHERITE_INGOT);
    }
    if (name.startsWith("GOLDEN_")) {
      return Optional.of(Material.GOLD_INGOT);
    }
    if (name.startsWith("STONE_")) {
      return Optional.of(Material.COBBLESTONE);
    }
    if (name.startsWith("LEATHER_")) {
      return Optional.of(Material.LEATHER);
    }
    if (name.startsWith("CHAINMAIL_")) {
      return Optional.of(Material.IRON_NUGGET);
    }
    return Optional.empty();
  }
}
