package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.geometry.Glance;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import org.bukkit.Location;
import org.bukkit.entity.Fireball;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.util.Vector;

/**
 * Repel's projectile-deflect hook: a projectile (arrow, trident, fireball, thrown item) about to
 * hit a creature carrying a deflecting buff ({@link
 * com.shepherdjerred.thestorm.spells.domain.lasting .Buffs#deflects}) misses and glances away
 * ({@link Glance}), keeping its shooter. Spell projectiles land their own blows first ({@link
 * SpellProjectiles}), so magic is not turned away. Nothing is deflected in a sealed world. Main
 * thread only.
 */
final class DeflectListener implements Listener {

  /** How much of its speed a glancing projectile keeps. */
  private static final double KEEP = 0.6;

  private final Lasting.Parts parts;

  DeflectListener(Lasting.Parts parts) {
    this.parts = parts;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onHit(ProjectileHitEvent event) {
    if (!(event.getHitEntity() instanceof LivingEntity holder)
        || parts.sealed().isSealed(holder.getWorld())
        || !parts.state().buffs().deflects(holder.getUniqueId(), parts.time().instant())) {
      return;
    }
    event.setCancelled(true);
    var projectile = event.getEntity();
    var at = projectile.getLocation();
    var glanced =
        Glance.off(vec(projectile.getVelocity()), vec(chest(holder)), vec(at.toVector()), KEEP);
    var velocity = new Vector(glanced.x(), glanced.y(), glanced.z());
    if (projectile instanceof Fireball fireball && velocity.lengthSquared() > 0) {
      fireball.setDirection(velocity.clone().normalize());
    }
    projectile.setVelocity(velocity);
    parts.fx().burst(SpellKind.REPEL, at, 8, 0.2);
  }

  private static Vector chest(LivingEntity holder) {
    Location at = holder.getLocation();
    return at.toVector().add(new Vector(0, holder.getHeight() / 2, 0));
  }

  private static Vec3 vec(Vector vector) {
    return new Vec3(vector.getX(), vector.getY(), vector.getZ());
  }
}
