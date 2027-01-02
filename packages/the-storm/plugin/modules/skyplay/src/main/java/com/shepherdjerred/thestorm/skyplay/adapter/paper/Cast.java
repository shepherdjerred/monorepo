package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.fishing.Line;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.Entity;
import org.bukkit.entity.FishHook;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.Player;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * One thrown hook. To hang in the air it is hooked to an invisible float: clients then draw it
 * there by themselves, where a hook held by pushing it up would shake.
 */
final class Cast {

  /** How far a bite pulls the hook down. */
  private static final double DIP = 0.5;

  private final Player angler;
  private final FishHook hook;
  private final int lure;
  private final int luck;
  private @Nullable Hanging hanging;

  private record Hanging(ItemDisplay anchor, Location at, Line line) {}

  Cast(Player angler, FishHook hook, EquipmentSlot hand) {
    this.angler = angler;
    this.hook = hook;
    var rod = angler.getInventory().getItem(hand);
    this.lure = level(rod, Enchantment.LURE);
    this.luck = level(rod, Enchantment.LUCK_OF_THE_SEA);
  }

  private static int level(ItemStack rod, Enchantment enchantment) {
    return rod.getEnchantmentLevel(enchantment);
  }

  Player angler() {
    return angler;
  }

  FishHook hook() {
    return hook;
  }

  /** The hand that holds the rod now: players may swap it to the other one while they wait. */
  EquipmentSlot hand() {
    return angler.getInventory().getItemInMainHand().getType() == Material.FISHING_ROD
        ? EquipmentSlot.HAND
        : EquipmentSlot.OFF_HAND;
  }

  int lure() {
    return lure;
  }

  int luck() {
    return luck;
  }

  /** The line once the hook hangs in the void; before that the hook is vanilla's. */
  Optional<Line> line() {
    return Optional.ofNullable(hanging).map(Hanging::line);
  }

  /** Stops the hook where it is. */
  void hang(Line line) {
    var at = hook.getLocation();
    at.setRotation(0, 0);
    var anchor =
        at.getWorld()
            .spawn(
                at,
                ItemDisplay.class,
                display -> {
                  display.setPersistent(false);
                  display.setTeleportDuration(2);
                });
    hook.setHookedEntity(anchor);
    hanging = new Hanging(anchor, at, line);
  }

  /** Shows whether something pulls at the hook. */
  void pull(boolean down) {
    if (hanging != null) {
      hanging.anchor().teleport(hanging.at().clone().subtract(0, down ? DIP : 0, 0));
    }
  }

  /** Takes the hook and its float out of the world. */
  void close() {
    hook.remove();
    if (hanging != null) {
      Entity anchor = hanging.anchor();
      anchor.remove();
    }
  }
}
