package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.domain.combat.Knockback;
import com.shepherdjerred.thestorm.snd.domain.geometry.Vec3;
import java.util.random.RandomGenerator;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** The knockback a hit gives, from the server's entities. */
final class HitKnockback {

  private HitKnockback() {}

  /**
   * The knockback {@code attacker}'s hit through {@code source} (themselves for melee, or their
   * projectile) gives {@code victim}: a level for sprinting and each of the weapon's Knockback in
   * melee, the bow's Punch for an arrow. An arrow pushes the way it flew: where it stops inside the
   * victim says nothing about where it came from.
   */
  static Vec3 push(Entity source, Player attacker, LivingEntity victim, RandomGenerator random) {
    var level = 0;
    if (source instanceof Player) {
      level =
          (attacker.isSprinting() ? 1 : 0)
              + KitFactory.enchantmentLevel(
                  attacker.getInventory().getItemInMainHand(), "knockback");
    }
    var at = Places.vec(Places.at(victim));
    var from = Places.vec(source.getLocation());
    if (source instanceof AbstractArrow arrow) {
      from = Knockback.shotFrom(at, Places.vec(arrow.getVelocity()), from);
    }
    var knockback =
        Knockback.compute(
            Knockback.Params.hit(from, at, Places.vec(victim.getVelocity()), level), random);
    if (source instanceof AbstractArrow arrow) {
      var bow = arrow.getWeapon();
      var punch = bow == null ? 0 : KitFactory.enchantmentLevel(bow, "punch");
      knockback = Knockback.finish(knockback.plus(Knockback.arrow(knockback, punch)));
    }
    return knockback;
  }
}
