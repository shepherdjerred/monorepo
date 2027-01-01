package com.shepherdjerred.thestorm.arena.adapter.paper;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Projectile;

/** Arrows belong to a single life. Never leave a recoverable projectile in a saved world. */
final class DuelShots {
  private final Map<Projectile, UUID> owners = new HashMap<>();

  void launch(AbstractArrow arrow, UUID player) {
    arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
    arrow.setPersistent(false);
    owners.put(arrow, player);
  }

  boolean owns(Projectile projectile) {
    return owners.containsKey(projectile);
  }

  boolean firedBy(Projectile projectile, UUID shooter) {
    return shooter.equals(owners.get(projectile));
  }

  void tick(Duels duels) {
    discard(shot -> !shot.isValid() || !duels.runningAt(shot.getLocation()));
  }

  void remove(UUID id) {
    discard(shot -> id.equals(owners.get(shot)));
  }

  private void discard(Predicate<Projectile> expired) {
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
