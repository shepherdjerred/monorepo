package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Whether a player stands at spawn: an arrival square, or near the essentials spawns. */
final class SpawnDeparture {

  private SpawnDeparture() {}

  static boolean atSpawn(TeleportFlow.Services services, Player player) {
    var here = Positions.current(player);
    if (services.arrivals().contains(here)) {
      return true;
    }
    var radius = services.arrivals().radius();
    return withinRadius(here, services.spawn(), radius)
        || withinRadius(here, services.newcomerSpawn(), radius);
  }

  private static boolean withinRadius(Location here, Position origin, int radius) {
    if (!here.getWorld().getName().equals(origin.world())) {
      return false;
    }
    var east = here.getX() - origin.x();
    var south = here.getZ() - origin.z();
    return east * east + south * south <= (double) radius * radius;
  }
}
