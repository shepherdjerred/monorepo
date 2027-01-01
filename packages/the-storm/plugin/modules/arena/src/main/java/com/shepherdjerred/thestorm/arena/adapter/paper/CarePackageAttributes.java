package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState;
import java.util.List;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.plugin.Plugin;

/**
 * Manages transient {@code care_package_*} attribute modifiers for Colosseum fighters. Transient
 * modifiers are never written to player data on crash, are stripped before snapshot restoration and
 * are defensively swept on join.
 */
final class CarePackageAttributes {

  private static final String PREFIX = "care_package_";
  private static final List<Attribute> MANAGED =
      List.of(
          Attribute.MAX_HEALTH,
          Attribute.SCALE,
          Attribute.ENTITY_INTERACTION_RANGE,
          Attribute.MOVEMENT_SPEED,
          Attribute.ATTACK_DAMAGE,
          Attribute.ATTACK_SPEED,
          Attribute.KNOCKBACK_RESISTANCE,
          Attribute.MAX_ABSORPTION);

  private final Plugin plugin;

  CarePackageAttributes(Plugin plugin) {
    this.plugin = plugin;
  }

  /** Recomputes all run-scoped care package attributes idempotently from {@code state}. */
  void sync(Player player, CarePackageState state) {
    clearStatic(player);
    addNumber(player, Attribute.MAX_HEALTH, "max_health", state.maxHealthDelta());
    if (state.has(CarePackagePerk.COLOSSUS_FRAME)) {
      addScalar(player, Attribute.SCALE, "scale", 0.35);
      addNumber(player, Attribute.ENTITY_INTERACTION_RANGE, "reach", 1.2);
      addScalar(player, Attribute.ATTACK_DAMAGE, "colossus_dmg", 0.35);
      addNumber(player, Attribute.KNOCKBACK_RESISTANCE, "colossus_kb", 0.55);
    }
    if (state.has(CarePackagePerk.VEX_FORM)) {
      addScalar(player, Attribute.SCALE, "scale", -0.28);
      addScalar(player, Attribute.MOVEMENT_SPEED, "vex_speed", 0.35);
      addScalar(player, Attribute.ATTACK_DAMAGE, "vex_dmg", 0.45);
    }
    if (state.has(CarePackagePerk.OMINOUS_WAGER)) {
      addScalar(player, Attribute.ATTACK_DAMAGE, "wager_dmg", 0.30);
    }
    if (state.has(CarePackagePerk.NETHERITE_CRUCIBLE)) {
      addScalar(player, Attribute.ATTACK_DAMAGE, "crucible_dmg", 0.50);
    }
    clampHealth(player);
    syncBerserker(player, state);
  }

  /** Updates the low-HP attack speed and damage bonus for Wither's Hunger. */
  void syncBerserker(Player player, CarePackageState state) {
    removeKey(player, Attribute.ATTACK_SPEED, "hunger_as");
    removeKey(player, Attribute.ATTACK_DAMAGE, "hunger_dmg");
    if (!state.has(CarePackagePerk.WITHERS_HUNGER)) {
      return;
    }
    var max = maxHealth(player);
    var missingFraction = Math.clamp(1.0 - player.getHealth() / Math.max(1.0, max), 0.0, 1.0);
    var bonus = missingFraction * 0.45;
    if (bonus > 0.01) {
      addScalar(player, Attribute.ATTACK_SPEED, "hunger_as", bonus);
      addScalar(player, Attribute.ATTACK_DAMAGE, "hunger_dmg", bonus);
    }
  }

  /** Temporarily raises MAX_ABSORPTION so Gladiator's Satchel hearts stick cleanly. */
  void grantAbsorption(Player player, double hearts) {
    var points = hearts * 2.0;
    removeKey(player, Attribute.MAX_ABSORPTION, "satchel_abs");
    addNumber(player, Attribute.MAX_ABSORPTION, "satchel_abs", points);
    player.setAbsorptionAmount(Math.max(player.getAbsorptionAmount(), points));
  }

  /** Removes every care package modifier and clamps health safely back to vanilla max. */
  void clear(Player player) {
    sweep(player);
    player.setAbsorptionAmount(0);
  }

  /** Defense-in-depth join sweep: strips any lingering {@code care_package_*} modifiers. */
  void sweep(Player player) {
    for (var attribute : MANAGED) {
      var instance = player.getAttribute(attribute);
      if (instance == null) {
        continue;
      }
      for (var modifier : List.copyOf(instance.getModifiers())) {
        if (owns(modifier.getKey())) {
          instance.removeModifier(modifier);
        }
      }
    }
    clampHealth(player);
  }

  private boolean owns(NamespacedKey key) {
    return key.getNamespace().equals(new NamespacedKey(plugin, PREFIX).getNamespace())
        && key.getKey().startsWith(PREFIX);
  }

  private void clearStatic(Player player) {
    for (var attribute : MANAGED) {
      if (attribute.equals(Attribute.MAX_ABSORPTION)) {
        continue;
      }
      var instance = player.getAttribute(attribute);
      if (instance == null) {
        continue;
      }
      for (var modifier : List.copyOf(instance.getModifiers())) {
        if (owns(modifier.getKey())) {
          instance.removeModifier(modifier);
        }
      }
    }
  }

  private record ModifierSpec(
      String suffix, double amount, AttributeModifier.Operation operation) {}

  private void addNumber(Player player, Attribute attribute, String suffix, double amount) {
    addModifier(
        player,
        attribute,
        new ModifierSpec(suffix, amount, AttributeModifier.Operation.ADD_NUMBER));
  }

  private void addScalar(Player player, Attribute attribute, String suffix, double amount) {
    addModifier(
        player,
        attribute,
        new ModifierSpec(suffix, amount, AttributeModifier.Operation.ADD_SCALAR));
  }

  private void addModifier(Player player, Attribute attribute, ModifierSpec spec) {
    if (Math.abs(spec.amount()) < 1e-6) {
      return;
    }
    AttributeInstance instance = player.getAttribute(attribute);
    if (instance == null) {
      return;
    }
    var key = new NamespacedKey(plugin, PREFIX + spec.suffix());
    removeKey(player, attribute, spec.suffix());
    instance.addTransientModifier(
        new AttributeModifier(key, spec.amount(), spec.operation(), EquipmentSlotGroup.ANY));
  }

  private void removeKey(Player player, Attribute attribute, String suffix) {
    var instance = player.getAttribute(attribute);
    if (instance == null) {
      return;
    }
    var expected = PREFIX + suffix;
    for (var modifier : List.copyOf(instance.getModifiers())) {
      if (modifier.getKey().equals(new NamespacedKey(plugin, expected))) {
        instance.removeModifier(modifier);
      }
    }
  }

  private static double maxHealth(Player player) {
    var instance = player.getAttribute(Attribute.MAX_HEALTH);
    return instance == null ? CarePackageState.BASE_MAX_HEALTH : instance.getValue();
  }

  private static void clampHealth(Player player) {
    var max = maxHealth(player);
    if (player.getHealth() > max) {
      player.setHealth(max);
    }
  }
}
