package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Harvest (II): the ripe crops around the caster are reaped into their inventory and replanted, in
 * land where the caster may both break and build. Each crop yields exactly what breaking it by hand
 * would; one of its seeds goes back into the ground, so a crop that dropped no seed is reaped
 * without being replanted. Every change is a logged block change in the caster's name. Overflow
 * drops at the caster's feet.
 */
final class Harvest implements Spell {

  /** Crops a hand can harvest and replant, with the item that plants each. */
  private static final Map<Material, Material> SEEDS =
      Map.of(
          Material.WHEAT, Material.WHEAT_SEEDS,
          Material.CARROTS, Material.CARROT,
          Material.POTATOES, Material.POTATO,
          Material.BEETROOTS, Material.BEETROOT_SEEDS,
          Material.NETHER_WART, Material.NETHER_WART,
          Material.COCOA, Material.COCOA_BEANS);

  private final SpellSettings.Radius settings;
  private final Toolbox tools;

  Harvest(SpellSettings.Radius settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.HARVEST;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var feet = Aim.pos(Magic.at(caster).getBlock());
    var radius = (int) Math.floor(settings.radius());
    var ripe =
        Aim.blocks(caster.getWorld(), Shapes.cylinder(feet, radius, 1, 1)).stream()
            .filter(Harvest::ripe)
            .toList();
    var breakable = tools.guard().blocks(caster, ProtectedAction.BREAK, ripe);
    var screened = tools.guard().blocks(caster, ProtectedAction.BUILD, breakable.allowed());
    if (breakable.isEmpty() || screened.isEmpty()) {
      var first = breakable.isEmpty() ? breakable : screened;
      return Result.err(CastProblem.nothingAllowed(first, SpellsCopy.targetRipeCropNearby()));
    }
    var crops = screened.allowed();
    return Result.ok(() -> {
      var reaped = new ArrayList<ItemStack>();
      for (var crop : crops) {
        reaped.addAll(reap(caster, crop));
      }
      caster
          .getInventory()
          .addItem(reaped.toArray(ItemStack[]::new))
          .values()
          .forEach(leftover ->
              caster
                  .getWorld()
                  .dropItem(Magic.at(caster), leftover)
                  .setOwner(caster.getUniqueId()));
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }

  private static boolean ripe(Block block) {
    return SEEDS.containsKey(block.getType())
        && block.getBlockData() instanceof Ageable ageable
        && ageable.getAge() >= ageable.getMaximumAge();
  }

  /** Breaks one ripe crop as a hand would, replanting it from its own drops. */
  private List<ItemStack> reap(Player caster, Block crop) {
    if (!ripe(crop) || !(crop.getBlockData() instanceof Ageable ageable)) {
      return List.of();
    }
    var drops = new ArrayList<>(crop.getDrops(caster.getInventory().getItemInMainHand(), caster));
    var replanted = takeSeed(drops, requireNonNull(SEEDS.get(crop.getType()), "ripe crop seed"));
    if (replanted) {
      ageable.setAge(0);
      tools.changes().set(caster.getName(), crop, ageable, true);
    } else {
      tools.changes().set(caster.getName(), crop, Material.AIR.createBlockData(), true);
    }
    tools.fx().burst(kind(), crop.getLocation().add(0.5, 0.5, 0.5), 4, 0.25);
    return drops;
  }

  /** Removes one {@code seed} from {@code drops}; false when they hold none. */
  private static boolean takeSeed(List<ItemStack> drops, Material seed) {
    for (var index = 0; index < drops.size(); index++) {
      var stack = drops.get(index);
      if (stack.getType() == seed) {
        if (stack.getAmount() == 1) {
          drops.remove(index);
        } else {
          drops.set(index, stack.asQuantity(stack.getAmount() - 1));
        }
        return true;
      }
    }
    return false;
  }
}
