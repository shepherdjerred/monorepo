package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.List;
import java.util.Optional;
import org.bukkit.Color;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.LeatherArmorMeta;

/**
 * What fighters wear. Everyone has a cap in their side's colour so the sides can be told apart; it
 * protects exactly as well as the helmet its wearer's gear would have included.
 */
final class WarKits {

  private static final int ARROWS = 64;

  /** A stack of what explosives take; a life gets three. */
  private static final int TNT = 64;

  private static final Color SAPPER = Color.fromRGB(0xE88020);
  private static final Color ENGINEER = Color.fromRGB(0xF0D830);

  private final NamespacedKey capArmor;
  private final Tags tags;

  WarKits(NamespacedKey capArmor, Tags tags) {
    this.capArmor = capArmor;
    this.tags = tags;
  }

  Tags tags() {
    return tags;
  }

  /** Has an armed automaton carry a charge, in orange so everyone knows to keep away. */
  static void sapper(Player body) {
    trade(body, SAPPER, Material.TNT);
  }

  /** Has an armed automaton carry bricks to build with, in yellow. */
  static void engineer(Player body) {
    trade(body, ENGINEER, Material.BRICKS);
  }

  private static void trade(Player body, Color color, Material load) {
    var inventory = body.getInventory();
    var vest = new ItemStack(Material.LEATHER_CHESTPLATE);
    vest.editMeta(LeatherArmorMeta.class, meta -> meta.setColor(color));
    inventory.setChestplate(vest);
    inventory.setItemInOffHand(new ItemStack(load));
  }

  /** Arms an automaton with {@code gear}; an archer also gets a bow. */
  void arm(Player body, BattleBots.Hands hands, Side side, Gear gear) {
    var inventory = body.getInventory();
    inventory.clear();
    wear(inventory, side, gear);
    sword(gear, inventory, hands.melee());
    tools(gear, inventory, hands);
    hands
        .bow()
        .ifPresent(slot -> {
          inventory.setItem(slot, new ItemStack(Material.BOW));
          inventory.setItem(PlayerInventorySlots.ARROWS, new ItemStack(Material.ARROW, ARROWS));
        });
  }

  /** Arms a player with iron and something to build and dig with. */
  void arm(Player player, Side side, WarConfig.Potency bombs) {
    var inventory = player.getInventory();
    inventory.clear();
    wear(inventory, side, Gear.IRON);
    inventory.setItemInOffHand(new ItemStack(Material.SHIELD));
    inventory.addItem(
        new ItemStack(Material.IRON_SWORD),
        new ItemStack(Material.BOW),
        tags.bow(0, bombs),
        tags.satchel(),
        tags.item(Arm.TURRET),
        tags.item(Arm.GOLEM),
        tags.item(Arm.WOLVES),
        new ItemStack(Material.IRON_PICKAXE),
        new ItemStack(Material.COBBLESTONE, 64),
        new ItemStack(Material.IRON_AXE),
        new ItemStack(Material.IRON_SHOVEL),
        new ItemStack(Material.OAK_PLANKS, 64),
        new ItemStack(Material.LADDER, 16),
        new ItemStack(Material.COOKED_BEEF, 16),
        new ItemStack(Material.TNT, TNT),
        new ItemStack(Material.TNT, TNT),
        new ItemStack(Material.TNT, TNT),
        new ItemStack(Material.ARROW, ARROWS));
    inventory.setHeldItemSlot(0);
  }

  /** Where an archer's arrows lie: outside the hotbar its hands use. */
  private static final class PlayerInventorySlots {
    private static final int ARROWS = 9;
  }

  private static void sword(Gear gear, PlayerInventory inventory, int slot) {
    switch (gear) {
      case NONE, MIXED -> inventory.setItem(slot, null);
      case LEATHER -> inventory.setItem(slot, new ItemStack(Material.WOODEN_SWORD));
      case COPPER -> inventory.setItem(slot, new ItemStack(Material.COPPER_SWORD));
      case IRON -> inventory.setItem(slot, new ItemStack(Material.IRON_SWORD));
      case DIAMOND -> inventory.setItem(slot, new ItemStack(Material.DIAMOND_SWORD));
    }
  }

  /** A pickaxe, a shovel and an axe, in the last slots its weapons leave free. */
  private static void tools(Gear gear, PlayerInventory inventory, BattleBots.Hands hands) {
    var tools =
        switch (gear) {
          case NONE, MIXED -> List.<Material>of();
          case LEATHER ->
              List.of(Material.WOODEN_PICKAXE, Material.WOODEN_SHOVEL, Material.WOODEN_AXE);
          case COPPER ->
              List.of(Material.COPPER_PICKAXE, Material.COPPER_SHOVEL, Material.COPPER_AXE);
          case IRON -> List.of(Material.IRON_PICKAXE, Material.IRON_SHOVEL, Material.IRON_AXE);
          case DIAMOND ->
              List.of(Material.DIAMOND_PICKAXE, Material.DIAMOND_SHOVEL, Material.DIAMOND_AXE);
        };
    var slot = 9;
    for (var tool : tools) {
      do {
        slot--;
      } while (slot == hands.melee() || hands.bow().equals(Optional.of(slot)));
      inventory.setItem(slot, new ItemStack(tool));
    }
  }

  private void wear(PlayerInventory inventory, Side side, Gear gear) {
    var armor =
        switch (gear) {
          case NONE, MIXED -> new Armor(0, List.of());
          case LEATHER ->
              new Armor(
                  1,
                  List.of(
                      Material.LEATHER_BOOTS,
                      Material.LEATHER_LEGGINGS,
                      Material.LEATHER_CHESTPLATE));
          case COPPER ->
              new Armor(
                  2,
                  List.of(
                      Material.COPPER_BOOTS, Material.COPPER_LEGGINGS, Material.COPPER_CHESTPLATE));
          case IRON ->
              new Armor(
                  2,
                  List.of(Material.IRON_BOOTS, Material.IRON_LEGGINGS, Material.IRON_CHESTPLATE));
          case DIAMOND ->
              new Armor(
                  3,
                  List.of(
                      Material.DIAMOND_BOOTS,
                      Material.DIAMOND_LEGGINGS,
                      Material.DIAMOND_CHESTPLATE));
        };
    if (!armor.pieces().isEmpty()) {
      inventory.setBoots(new ItemStack(armor.pieces().get(0)));
      inventory.setLeggings(new ItemStack(armor.pieces().get(1)));
      inventory.setChestplate(new ItemStack(armor.pieces().get(2)));
    }
    inventory.setHelmet(cap(side, armor.cap()));
  }

  /**
   * A gear's armour.
   *
   * @param cap how well its helmet protects
   * @param pieces boots, leggings and chestplate, or nothing
   */
  private record Armor(int cap, List<Material> pieces) {}

  private ItemStack cap(Side side, int armor) {
    var cap = new ItemStack(Material.LEATHER_HELMET);
    cap.editMeta(
        LeatherArmorMeta.class,
        meta -> {
          meta.setColor(Tags.color(side));
          meta.setUnbreakable(true);
          meta.addAttributeModifier(
              Attribute.ARMOR,
              new AttributeModifier(
                  capArmor,
                  armor,
                  AttributeModifier.Operation.ADD_NUMBER,
                  EquipmentSlotGroup.HEAD));
        });
    return cap;
  }
}
