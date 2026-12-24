package com.shepherdjerred.thestorm.towns.adapter.paper;

import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.AreaEffectCloud;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Projectile;
import org.bukkit.projectiles.BlockProjectileSource;

/** Where a world effect carried by an entity started. */
final class Origins {

  private Origins() {}

  /**
   * Where {@code entity}'s effect comes from: a projectile's or potion cloud's dispenser or
   * shooter; otherwise where the entity was spawned (a falling block's or primed TNT's starting
   * point); otherwise where it is now.
   */
  static Location of(Entity entity) {
    var shooter =
        switch (entity) {
          case Projectile projectile -> projectile.getShooter();
          case AreaEffectCloud cloud -> cloud.getSource();
          default -> null;
        };
    if (shooter != null) {
      if (shooter instanceof BlockProjectileSource block) {
        return block.getBlock().getLocation();
      }
      if (shooter instanceof Entity source) {
        return source.getLocation();
      }
    }
    var origin = entity.getOrigin();
    // An origin in a world that is no longer loaded has no world to look land up in.
    return origin != null && origin.getWorld() != null ? origin : entity.getLocation();
  }

  /**
   * Where damage nobody can be blamed for started: the entity carrying it back to its dispenser,
   * TNT block or spawn point, else the explosion's centre, else where {@code victim} stands.
   *
   * <p>Paper takes a source location's world from the entity that caused the damage, so a bed's or
   * respawn anchor's blast has a position but no world. A blast only reaches entities in its own
   * world, so that world is the victim's.
   */
  static Location of(DamageSource source, Entity victim) {
    var direct = source.getDirectEntity();
    if (direct != null) {
      return of(direct);
    }
    var from = source.getSourceLocation();
    if (from == null) {
      return victim.getLocation();
    }
    if (from.getWorld() == null) {
      from = from.clone();
      from.setWorld(victim.getWorld());
    }
    return from;
  }
}
