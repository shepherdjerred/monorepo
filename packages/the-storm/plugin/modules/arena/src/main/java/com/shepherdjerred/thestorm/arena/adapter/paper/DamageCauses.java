package com.shepherdjerred.thestorm.arena.adapter.paper;

import java.util.Locale;
import java.util.Objects;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EvokerFangs;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Projectile;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;

/** Who or what is behind damage in a survival run. */
final class DamageCauses {

  private DamageCauses() {}

  /** The mob or player behind {@code damager}, or {@code damager} itself. */
  static Entity source(Entity damager) {
    if (damager instanceof Projectile projectile
        && projectile.getShooter() instanceof LivingEntity shooter) return shooter;
    if (damager instanceof EvokerFangs fangs && fangs.getOwner() != null)
      return Objects.requireNonNull(fangs.getOwner());
    return damager;
  }

  /**
   * What to call the damage: an enemy or boss by its wave name, anything else that hit them by its
   * type, and damage nothing dealt by its kind, such as {@code fall}. Never who or where. All are
   * spelled like wave names, because an arrow can outlive the enemy that shot it and that enemy's
   * wave name.
   */
  static String name(EntityDamageEvent event, SurvivalCombat combat) {
    if (event instanceof EntityDamageByEntityEvent hit) {
      var source = source(hit.getDamager());
      return combat.type(source).orElseGet(() -> spelled(source.getType().name()));
    }
    return spelled(event.getCause().name());
  }

  private static String spelled(String constant) {
    return constant.toLowerCase(Locale.ROOT).replace('_', '-');
  }
}
