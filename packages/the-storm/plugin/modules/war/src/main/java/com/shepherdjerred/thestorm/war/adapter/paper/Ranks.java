package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;

/** Everybody fighting right now: players, automatons and creatures. */
interface Ranks {

  /** The living fighters of {@code side}. */
  List<LivingEntity> of(Side side);

  /** Whether {@code fighter} is a player. */
  boolean played(UUID fighter);

  /** The side {@code fighter} is on. */
  Optional<Side> side(UUID fighter);

  /** The nearest enemy of {@code side} within {@code range} of {@code from}. */
  default Optional<LivingEntity> nearestFoe(Side side, Location from, double range) {
    return of(side.other()).stream()
        .filter(foe -> foe.getLocation().distanceSquared(from) <= range * range)
        .min(Comparator.comparingDouble(foe -> foe.getLocation().distanceSquared(from)));
  }
}
