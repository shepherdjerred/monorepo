package com.shepherdjerred.thestorm.arena.adapter.paper;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;

/**
 * Projectiles and lingering effects belong to a single life. Never leave a recoverable projectile
 * in a saved world.
 */
final class DuelShots {
  private final Map<Entity, UUID> owners = new HashMap<>();

  void launch(Entity shot, UUID player) {
    if (shot instanceof AbstractArrow arrow) {
      arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
    }
    shot.setPersistent(false);
    owners.put(shot, player);
  }

  boolean owns(Entity projectile) {
    return owners.containsKey(projectile);
  }

  @org.jspecify.annotations.Nullable UUID owner(Entity effect) {
    return owners.get(effect);
  }

  boolean firedBy(Entity projectile, UUID shooter) {
    return shooter.equals(owners.get(projectile));
  }

  boolean windImpact(UUID owner, Duels court, org.bukkit.Location target) {
    return owners.entrySet().stream()
        .anyMatch(entry ->
            entry.getValue().equals(owner)
                && entry.getKey() instanceof org.bukkit.entity.WindCharge shot
                && shot.isValid()
                && court.runningAt(shot.getLocation())
                && shot.getLocation().distanceSquared(target) <= 16);
  }

  void tick(Duels duels) {
    discard(shot -> !shot.isValid() || !duels.runningAt(shot.getLocation()));
  }

  void remove(UUID id) {
    discard(shot -> id.equals(owners.get(shot)));
  }

  private void discard(Predicate<Entity> expired) {
    owners
        .keySet()
        .removeIf(shot -> {
          if (!expired.test(shot)) return false;
          shot.remove();
          return true;
        });
  }

  void clear() {
    owners.keySet().forEach(Entity::remove);
    owners.clear();
  }
}
