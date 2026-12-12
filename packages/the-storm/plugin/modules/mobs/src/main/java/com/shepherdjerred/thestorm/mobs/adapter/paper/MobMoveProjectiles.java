package com.shepherdjerred.thestorm.mobs.adapter.paper;

import java.util.function.Consumer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Fireball;
import org.bukkit.entity.LargeFireball;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.SmallFireball;
import org.bukkit.entity.Snowball;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;

/** Native projectiles preserve shielding, collision and damage event behavior. */
final class MobMoveProjectiles {
  static final NamespacedKey KEY = new NamespacedKey("thestorm", "mob_special_projectile");
  static final NamespacedKey MINIMUM_LEVEL =
      new NamespacedKey("thestorm", "mob_projectile_min_level");

  private MobMoveProjectiles() {}

  record Aim(Location from, Location to) {
    Vector direction(double angle) {
      var delta = to.toVector().subtract(from.toVector());
      return delta.lengthSquared() < 0.001
          ? from.getDirection()
          : delta.normalize().rotateAroundY(angle);
    }
  }

  static Arrow arrow(Mob mob, Aim aim, double angle, boolean pierces) {
    var direction = aim.direction(angle);
    var at = muzzle(aim, direction);
    return at.getWorld()
        .spawn(
            at,
            Arrow.class,
            arrow -> {
              configure(arrow, mob, direction.clone().multiply(1.15));
              arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
              arrow.setDamage(1.5);
              arrow.setPierceLevel(pierces ? 1 : 0);
            });
  }

  static void fireball(Mob mob, Aim aim, double angle, boolean large) {
    var direction = aim.direction(angle);
    var at = muzzle(aim, direction);
    Consumer<Fireball> initialize =
        ball -> {
          configure(ball, mob, direction.clone().multiply(0.85));
          ball.setAcceleration(direction.clone().multiply(0.05));
          ball.setIsIncendiary(false);
          ball.setYield(0);
        };
    if (large) {
      at.getWorld().spawn(at, LargeFireball.class, initialize);
    } else {
      at.getWorld().spawn(at, SmallFireball.class, initialize);
    }
  }

  static void throwItem(Mob mob, Aim aim) {
    var direction = aim.direction(0);
    var at = muzzle(aim, direction);
    at.getWorld()
        .spawn(
            at,
            Snowball.class,
            ball -> {
              configure(ball, mob, direction.clone().multiply(0.85));
              ball.setItem(new ItemStack(Material.GOLD_NUGGET));
            });
  }

  private static Location muzzle(Aim aim, Vector direction) {
    var offset = aim.from().clone().add(direction.clone().multiply(0.65));
    if (offset.getWorld().isChunkLoaded(offset.getBlockX() >> 4, offset.getBlockZ() >> 4)
        && offset.getBlock().isPassable()) return offset;
    return aim.from();
  }

  private static void configure(Projectile projectile, Mob mob, Vector motion) {
    projectile.getPersistentDataContainer().set(KEY, PersistentDataType.BOOLEAN, true);
    projectile.setShooter(mob);
    projectile.setVelocity(motion);
  }
}
