package com.shepherdjerred.thestorm.war.adapter.paper;

import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Hanging;
import org.bukkit.util.Vector;

/**
 * A town's furniture that is not made of blocks: item frames, paintings and armour stands. None of
 * it may be broken ({@link GroundListener}); armour stands are also kept from falling and drifting
 * when the ground under them goes.
 */
final class Fixtures {

  private record Stand(ArmorStand stand, Location at, boolean moves) {}

  private final Restore.Plot plot;
  private final List<Stand> stands = new ArrayList<>();

  Fixtures(Restore.Plot plot) {
    this.plot = plot;
  }

  static boolean is(Entity entity) {
    return entity instanceof Hanging || entity instanceof ArmorStand;
  }

  /** Holds every armour stand where it is. The server forgets this hold if it stops. */
  void hold() {
    for (var stand : plot.world().getEntitiesByClass(ArmorStand.class)) {
      if (!plot.keeps(stand.getLocation())) continue;
      stands.add(new Stand(stand, stand.getLocation(), stand.canMove()));
      stand.setCanMove(false);
    }
  }

  /** Lets them go again, where they were. */
  void free() {
    for (var held : stands) {
      var stand = held.stand();
      if (!stand.isValid()) continue;
      // Gravity has been pulling at it all along.
      stand.setVelocity(new Vector());
      stand.setFallDistance(0);
      if (!stand.getLocation().equals(held.at())) stand.teleport(held.at());
      stand.setCanMove(held.moves());
    }
    stands.clear();
  }
}
