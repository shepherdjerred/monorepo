package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import java.util.List;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.ExperienceOrb;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;

/** Dropped items and experience a caster may move without pulling loot out of protected land. */
final class LooseTargets {

  private LooseTargets() {}

  static List<Entity> nearby(
      Toolbox tools, Player caster, double radius, Predicate<Entity> accepts) {
    var from = Magic.at(caster);
    return from
        .getWorld()
        .getNearbyEntities(
            from,
            radius,
            radius,
            radius,
            entity ->
                (entity instanceof Item || entity instanceof ExperienceOrb)
                    && entity.getLocation().distanceSquared(from) <= radius * radius
                    && accepts.test(entity)
                    && mayMove(tools, caster, entity.getLocation()))
        .stream()
        .toList();
  }

  private static boolean mayMove(Toolbox tools, Player caster, Location at) {
    return tools.guard().denial(caster, ProtectedAction.BUILD, at).isEmpty();
  }
}
