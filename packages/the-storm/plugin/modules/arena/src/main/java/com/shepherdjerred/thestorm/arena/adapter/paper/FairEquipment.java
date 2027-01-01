package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.FairKit;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.PotionType;

/** One source for the live loadout and the read-only previews. */
record FairEquipment(List<ItemStack> armor, List<ItemStack> supplies, boolean shield) {
  static FairEquipment of(FairKit kit) {
    return switch (kit) {
      case SWORD -> iron(false, Material.IRON_SWORD);
      case AXE_AND_SHIELD -> iron(true, Material.IRON_AXE);
      case SPEAR -> iron(true, Material.IRON_SPEAR);
      case ARCHER -> ranged(chainmail(), Material.STONE_SWORD, Material.BOW);
      case CROSSBOW -> ranged(chainmail(), Material.IRON_AXE, Material.CROSSBOW);
      case SKIRMISHER ->
          new FairEquipment(
              leather(),
              List.of(
                  item(Material.IRON_SWORD),
                  item(Material.BOW),
                  ItemStack.of(Material.ARROW, 24),
                  ItemStack.of(Material.ENDER_PEARL, 3),
                  ItemStack.of(Material.WIND_CHARGE, 6)),
              false);
      case ALCHEMIST ->
          new FairEquipment(
              ironArmor(),
              List.of(
                  item(Material.IRON_SWORD),
                  potion(Material.SPLASH_POTION, PotionType.STRONG_HEALING),
                  potion(Material.SPLASH_POTION, PotionType.STRONG_HEALING),
                  potion(Material.SPLASH_POTION, PotionType.POISON),
                  potion(Material.SPLASH_POTION, PotionType.POISON)),
              false);
      case SCOUT ->
          new FairEquipment(
              chainmail(),
              List.of(
                  item(Material.IRON_SWORD),
                  item(Material.BOW),
                  ItemStack.of(Material.ARROW, 24),
                  potion(Material.POTION, PotionType.SWIFTNESS),
                  potion(Material.POTION, PotionType.SWIFTNESS)),
              false);
      case HEAVY ->
          new FairEquipment(
              armor(
                  Material.DIAMOND_HELMET,
                  Material.DIAMOND_CHESTPLATE,
                  Material.DIAMOND_LEGGINGS,
                  Material.DIAMOND_BOOTS),
              List.of(item(Material.DIAMOND_SWORD), item(Material.DIAMOND_AXE)),
              true);
      case BOXER -> new FairEquipment(leather(), List.of(), false);
    };
  }

  static String label(FairKit kit) {
    return switch (kit) {
      case SWORD -> ArenaCopy.duelKitSword();
      case AXE_AND_SHIELD -> ArenaCopy.duelKitAxeAndShield();
      case SPEAR -> ArenaCopy.duelKitSpear();
      case ARCHER -> ArenaCopy.duelKitArcher();
      case CROSSBOW -> ArenaCopy.duelKitCrossbow();
      case SKIRMISHER -> ArenaCopy.duelKitSkirmisher();
      case ALCHEMIST -> ArenaCopy.duelKitAlchemist();
      case SCOUT -> ArenaCopy.duelKitScout();
      case HEAVY -> ArenaCopy.duelKitHeavy();
      case BOXER -> ArenaCopy.duelKitBoxer();
    };
  }

  List<ItemStack> inventory() {
    var result = new ArrayList<>(supplies);
    result.add(ItemStack.of(Material.COOKED_BEEF, 8));
    return result;
  }

  private static FairEquipment ranged(List<ItemStack> armor, Material weapon, Material bow) {
    return new FairEquipment(
        armor, List.of(item(weapon), item(bow), ItemStack.of(Material.ARROW, 24)), false);
  }

  private static FairEquipment iron(boolean shield, Material weapon) {
    return new FairEquipment(ironArmor(), List.of(item(weapon)), shield);
  }

  private static List<ItemStack> ironArmor() {
    return armor(
        Material.IRON_HELMET,
        Material.IRON_CHESTPLATE,
        Material.IRON_LEGGINGS,
        Material.IRON_BOOTS);
  }

  private static List<ItemStack> chainmail() {
    return armor(
        Material.CHAINMAIL_HELMET,
        Material.CHAINMAIL_CHESTPLATE,
        Material.CHAINMAIL_LEGGINGS,
        Material.CHAINMAIL_BOOTS);
  }

  private static List<ItemStack> leather() {
    return armor(
        Material.LEATHER_HELMET,
        Material.LEATHER_CHESTPLATE,
        Material.LEATHER_LEGGINGS,
        Material.LEATHER_BOOTS);
  }

  private static List<ItemStack> armor(
      Material head, Material chest, Material legs, Material feet) {
    return List.of(item(head), item(chest), item(legs), item(feet));
  }

  private static ItemStack item(Material material) {
    return ItemStack.of(material);
  }

  private static ItemStack potion(Material material, PotionType type) {
    var item = ItemStack.of(material);
    item.editMeta(PotionMeta.class, meta -> meta.setBasePotionType(type));
    return item;
  }
}
