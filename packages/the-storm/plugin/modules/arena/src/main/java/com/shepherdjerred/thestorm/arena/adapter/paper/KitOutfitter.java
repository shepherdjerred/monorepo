package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import com.shepherdjerred.thestorm.arena.domain.kit.GearProgression;
import com.shepherdjerred.thestorm.arena.domain.kit.ItemSpec;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import java.util.List;
import java.util.stream.Stream;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.potion.PotionEffect;

/** Equips, upgrades and repairs Colosseum class kits inside a running match. */
final class KitOutfitter {

  private final ClassBook classes;
  private final ItemFactory items;

  KitOutfitter(ClassBook classes, ItemFactory items) {
    this.classes = classes;
    this.items = items;
  }

  void equip(Player player, String kit) {
    var arenaClass = classes.require(kit);
    PlayerStates.wipe(player, GameMode.SURVIVAL);
    var inventory = player.getInventory();
    for (var index = 0; index < arenaClass.items().size(); index++) {
      var spec = GearProgression.at(arenaClass.items().get(index), 1);
      var stack =
          GearProgression.equipment(spec)
              ? items.classGear(spec, kit + ":" + index)
              : items.arenaItem(spec);
      spec.slot()
          .ifPresentOrElse(
              slot -> inventory.setItem(MobFactory.slot(slot), stack),
              () -> inventory.addItem(stack));
    }
    arenaClass
        .effects()
        .forEach((key, amplifier) ->
            player.addPotionEffect(
                new PotionEffect(
                    ItemFactory.effect(key).orElseThrow(),
                    PotionEffect.INFINITE_DURATION,
                    amplifier)));
  }

  void upgrade(Player player, String kit, int wave) {
    var inventory = player.getInventory();
    var specs = classes.require(kit).items();
    for (var index = 0; index < specs.size(); index++) {
      var spec = specs.get(index);
      if (GearProgression.equipment(spec)) {
        upgradeGear(player, spec, kit + ":" + index, wave);
      }
    }
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      var stack = inventory.getItem(slot);
      if (stack != null && items.isArenaItem(stack) && stack.getType().getMaxDurability() > 0) {
        // Food and other undamageable items must not gain a damage component: it stops them
        // stacking with the next wave's fresh copies.
        stack.editMeta(Damageable.class, meta -> meta.setDamage(0));
      }
    }
    var stacks =
        classes.require(kit).upgrade().stream().map(items::arenaItem).toArray(ItemStack[]::new);
    inventory.addItem(stacks);
    Texts.info(player, ArenaCopy.gameKitUpgraded(wave));
  }

  private void upgradeGear(Player player, ItemSpec spec, String gearId, int wave) {
    var inventory = player.getInventory();
    var replacement = items.classGear(GearProgression.at(spec, wave), gearId);
    var found = false;
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      var current = inventory.getItem(slot);
      if (current != null && items.isClassGear(current, gearId)) {
        inventory.setItem(slot, replacement.clone());
        found = true;
      }
    }
    if (!found) {
      spec.slot()
          .ifPresentOrElse(
              slot -> {
                if (inventory.getItem(MobFactory.slot(slot)).isEmpty()) {
                  inventory.setItem(MobFactory.slot(slot), replacement);
                }
              },
              () -> inventory.addItem(replacement));
    }
  }

  static List<ItemSpec> specs(ClassBook classes) {
    return classes.classes().values().stream()
        .flatMap(c -> Stream.concat(GearProgression.templates(c).stream(), c.upgrade().stream()))
        .toList();
  }
}
